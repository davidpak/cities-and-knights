//! The network: a small multi-layer perceptron that reads a position (see encode.rs) and says how likely each
//! player is to win from it. Written out by hand (forward, backward, Adam) so training needs nothing but Rust.
//!
//! Inputs are mostly zero, so the first layer only does work for the inputs that aren't (its weights are stored
//! input by input, each a row of the hidden width), which is most of the speed.

use std::io::{Read, Write};

pub const OUT: usize = 4;

#[derive(Clone)]
pub struct Net {
    pub inputs: usize,
    pub h1: usize,
    pub h2: usize,
    /// input-major: row i is the first layer's weights from input i
    pub w1: Vec<f32>,
    pub b1: Vec<f32>,
    /// out-major: row j is the second layer's weights into unit j
    pub w2: Vec<f32>,
    pub b2: Vec<f32>,
    pub w3: Vec<f32>,
    pub b3: Vec<f32>,
}

/// a small deterministic generator for initial weights
fn gauss(state: &mut u64) -> f32 {
    let mut u = || {
        *state ^= *state << 13;
        *state ^= *state >> 7;
        *state ^= *state << 17;
        ((*state >> 11) as f64 / (1u64 << 53) as f64).max(1e-12)
    };
    let (a, b) = (u(), u());
    ((-2. * a.ln()).sqrt() * (2. * std::f64::consts::PI * b).cos()) as f32
}

pub struct Scratch {
    a1: Vec<f32>,
    a2: Vec<f32>,
    nz: Vec<(usize, f32)>,
}

impl Net {
    pub fn new(inputs: usize, h1: usize, h2: usize, seed: u64) -> Net {
        let mut s = seed | 1;
        let mut init = |n: usize, fan_in: usize| (0..n).map(|_| gauss(&mut s) * (2. / fan_in as f32).sqrt()).collect::<Vec<f32>>();
        // (the first layer sees ~10% of its inputs at once: scaled for those, not all of them)
        let w1 = init(inputs * h1, inputs / 10);
        let w2 = init(h2 * h1, h1);
        let w3: Vec<f32> = init(OUT * h2, h2).into_iter().map(|x| x * 0.1).collect();
        Net { inputs, h1, h2, w1, b1: vec![0.; h1], w2, b2: vec![0.; h2], w3, b3: vec![0.; OUT] }
    }
    pub fn scratch(&self) -> Scratch {
        Scratch { a1: vec![0.; self.h1], a2: vec![0.; self.h2], nz: Vec::with_capacity(512) }
    }

    /// the four logits (who wins: me, the next player, ...)
    pub fn forward(&self, x: &[f32], s: &mut Scratch) -> [f32; OUT] {
        s.nz.clear();
        for (i, &v) in x.iter().enumerate() {
            if v != 0. {
                s.nz.push((i, v));
            }
        }
        self.forward_sparse(s)
    }

    fn forward_sparse(&self, s: &mut Scratch) -> [f32; OUT] {
        let (h1, h2) = (self.h1, self.h2);
        s.a1.copy_from_slice(&self.b1);
        for &(i, v) in &s.nz {
            let row = &self.w1[i * h1..(i + 1) * h1];
            for (a, w) in s.a1.iter_mut().zip(row) {
                *a += v * w;
            }
        }
        for a in s.a1.iter_mut() {
            *a = a.max(0.);
        }
        for j in 0..h2 {
            let row = &self.w2[j * h1..(j + 1) * h1];
            let mut z = self.b2[j];
            for (a, w) in s.a1.iter().zip(row) {
                z += a * w;
            }
            s.a2[j] = z.max(0.);
        }
        let mut out = [0f32; OUT];
        for k in 0..OUT {
            let row = &self.w3[k * h2..(k + 1) * h2];
            out[k] = self.b3[k] + s.a2.iter().zip(row).map(|(a, w)| a * w).sum::<f32>();
        }
        out
    }

    /// The same pass, for learning: the sums are taken sixteen abreast (see `dot`), which is several times quicker.
    /// The logits differ from `forward`'s in the last decimal only (the order the terms are added in).
    fn forward_wide(&self, s: &mut Scratch) -> [f32; OUT] {
        let (h1, h2) = (self.h1, self.h2);
        s.a1.copy_from_slice(&self.b1);
        for &(i, v) in &s.nz {
            let row = &self.w1[i * h1..(i + 1) * h1];
            for (a, w) in s.a1.iter_mut().zip(row) {
                *a += v * w;
            }
        }
        for a in s.a1.iter_mut() {
            *a = a.max(0.);
        }
        for (j, a2) in s.a2.iter_mut().enumerate() {
            *a2 = (self.b2[j] + dot(&s.a1, &self.w2[j * h1..(j + 1) * h1])).max(0.);
        }
        let mut out = [0f32; OUT];
        for k in 0..OUT {
            out[k] = self.b3[k] + dot(&s.a2, &self.w3[k * h2..(k + 1) * h2]);
        }
        out
    }

    /// the chance that the one who sees (slot 0) wins, among the n players in the game
    pub fn value(&self, x: &[f32], players: usize, s: &mut Scratch) -> f32 {
        softmax(&self.forward(x, s), players)[0]
    }

    pub fn save(&self, path: &str) -> std::io::Result<()> {
        let mut f = std::io::BufWriter::new(std::fs::File::create(path)?);
        f.write_all(b"TPNET1")?;
        for d in [self.inputs, self.h1, self.h2] {
            f.write_all(&(d as u32).to_le_bytes())?;
        }
        for v in [&self.w1, &self.b1, &self.w2, &self.b2, &self.w3, &self.b3] {
            for x in v.iter() {
                f.write_all(&x.to_le_bytes())?;
            }
        }
        Ok(())
    }
    pub fn load(path: &str) -> std::io::Result<Net> {
        let mut bytes = vec![];
        std::fs::File::open(path)?.read_to_end(&mut bytes)?;
        if &bytes[..6] != b"TPNET1" {
            return Err(std::io::Error::other("not a network file"));
        }
        let u = |i: usize| u32::from_le_bytes(bytes[6 + 4 * i..10 + 4 * i].try_into().unwrap()) as usize;
        let (inputs, h1, h2) = (u(0), u(1), u(2));
        let mut at = 18;
        let mut take = |n: usize| {
            let v: Vec<f32> = bytes[at..at + 4 * n].chunks(4).map(|c| f32::from_le_bytes(c.try_into().unwrap())).collect();
            at += 4 * n;
            v
        };
        Ok(Net { inputs, h1, h2, w1: take(inputs * h1), b1: take(h1), w2: take(h2 * h1), b2: take(h2), w3: take(OUT * h2), b3: take(OUT) })
    }
}

/// Numbers too small to matter (under about 1e-38) count as nothing, on this thread from here on. A weight that
/// has faded to almost nothing otherwise makes every sum it is in dozens of times slower: the processor handles
/// such numbers one at a time, by a slow path.
pub fn flush_tiny() {
    #[cfg(target_arch = "x86_64")]
    unsafe {
        let mut csr = 0u32;
        core::arch::asm!("stmxcsr [{}]", in(reg) &mut csr, options(nostack));
        csr |= 0x8040;
        core::arch::asm!("ldmxcsr [{}]", in(reg) &csr, options(nostack, readonly));
    }
}

/// A sum of products, kept as sixteen running sums side by side: added one after another (as a plain loop must,
/// to give the same answer to the last bit) each addition waits for the one before, and that wait is most of the
/// time a wide layer takes.
#[inline]
fn dot(a: &[f32], b: &[f32]) -> f32 {
    const L: usize = 16;
    let mut acc = [0f32; L];
    let (ca, cb) = (a.chunks_exact(L), b.chunks_exact(L));
    let (ra, rb) = (ca.remainder(), cb.remainder());
    for (x, y) in ca.zip(cb) {
        for l in 0..L {
            acc[l] += x[l] * y[l];
        }
    }
    let mut sum = 0f32;
    for l in 0..L {
        sum += acc[l];
    }
    for (x, y) in ra.iter().zip(rb) {
        sum += x * y;
    }
    sum
}

pub fn softmax(z: &[f32; OUT], players: usize) -> [f32; OUT] {
    let m = z[..players].iter().cloned().fold(f32::MIN, f32::max);
    let mut p = [0f32; OUT];
    let mut s = 0.;
    for k in 0..players {
        p[k] = (z[k] - m).exp();
        s += p[k];
    }
    for k in 0..players {
        p[k] /= s;
    }
    p
}

/// one training example: a position (quantised to bytes, value/255), whose seat won (relative to the one who sees),
/// how many played, and the points each seat finished with (from the one who sees; all zero when not known)
#[derive(Clone)]
pub struct Sample {
    pub x: Vec<u8>,
    pub winner: u8,
    pub players: u8,
    pub pts: [u8; OUT],
}

pub fn quantise(x: &[f32]) -> Vec<u8> {
    x.iter().map(|&v| (v.clamp(0., 1.) * 255.).round() as u8).collect()
}

/// the mean loss (cross-entropy of who won) on samples it hasn't learned from: how well it predicts new games
pub fn loss(net: &Net, samples: &[Sample]) -> f32 {
    let part = |samples: &[Sample]| {
        let mut s = net.scratch();
        let mut total = 0f64;
        for smp in samples {
            s.nz.clear();
            for (i, &q) in smp.x.iter().enumerate() {
                if q != 0 {
                    s.nz.push((i, q as f32 / 255.));
                }
            }
            let p = softmax(&net.forward_wide(&mut s), smp.players as usize);
            total -= p[smp.winner as usize].max(1e-7).ln() as f64;
        }
        total
    };
    // (shared between the cores: the parts are added in order, so the answer doesn't depend on timing)
    let threads = std::thread::available_parallelism().map_or(1, |n| n.get()).min(samples.len().max(1));
    let per = samples.len().div_ceil(threads).max(1);
    let total: f64 = std::thread::scope(|sc| {
        let hands: Vec<_> = samples
            .chunks(per)
            .map(|c| {
                sc.spawn(move || {
                    flush_tiny();
                    part(c)
                })
            })
            .collect();
        hands.into_iter().map(|h| h.join().unwrap()).sum()
    });
    (total / samples.len().max(1) as f64) as f32
}

/// the gradient of a run of samples, added into `g`: returns their summed loss
fn grad(net: &Net, soft_all: f32, teacher: Option<(&Net, f32)>, batch: &[&Sample], g: &mut Net) -> f32 {
    let (h1, h2) = (net.h1, net.h2);
    let mut s = net.scratch();
    let mut ts = teacher.map(|(t, _)| t.scratch());
    let mut d2 = vec![0f32; h2];
    let mut d1 = vec![0f32; h1];
    let mut loss = 0.;
    for smp in batch {
        s.nz.clear();
        for (i, &q) in smp.x.iter().enumerate() {
            if q != 0 {
                s.nz.push((i, q as f32 / 255.));
            }
        }
        let z = net.forward_wide(&mut s);
        let n = smp.players as usize;
        let p = softmax(&z, n);
        // what to learn towards: who won, blended with each seat's share of the final points
        let total: f32 = smp.pts[..n].iter().map(|&v| v as f32).sum();
        let soft = if total > 0. { soft_all } else { 0. };
        // (and, with a teacher, a share of what an earlier network makes of this same position: one game's result
        // is mostly dice, the teacher's reading is the average over the many games it learned from)
        let taught = teacher.zip(ts.as_mut()).map(|((t, share), ts)| {
            ts.nz.clear();
            ts.nz.extend_from_slice(&s.nz);
            (softmax(&t.forward_wide(ts), n), share)
        });
        // output layer
        let mut dz = [0f32; OUT];
        for k in 0..n {
            let mut t = (1. - soft) * if k == smp.winner as usize { 1. } else { 0. } + if soft > 0. { soft * smp.pts[k] as f32 / total } else { 0. };
            if let Some((tp, share)) = taught {
                t = (1. - share) * t + share * tp[k];
            }
            loss -= t * p[k].max(1e-7).ln();
            dz[k] = p[k] - t;
        }
        d2.iter_mut().for_each(|x| *x = 0.);
        for k in 0..n {
            g.b3[k] += dz[k];
            let dk = dz[k];
            let grow = &mut g.w3[k * h2..(k + 1) * h2];
            let wrow = &net.w3[k * h2..(k + 1) * h2];
            for (((gr, d), a), w) in grow.iter_mut().zip(d2.iter_mut()).zip(&s.a2).zip(wrow) {
                *gr += dk * a;
                *d += dk * w;
            }
        }
        // second layer
        d1.iter_mut().for_each(|x| *x = 0.);
        for j in 0..h2 {
            if s.a2[j] <= 0. {
                continue;
            }
            let dj = d2[j];
            g.b2[j] += dj;
            let grow = &mut g.w2[j * h1..(j + 1) * h1];
            let wrow = &net.w2[j * h1..(j + 1) * h1];
            for (((gr, d), a), w) in grow.iter_mut().zip(d1.iter_mut()).zip(&s.a1).zip(wrow) {
                *gr += dj * a;
                *d += dj * w;
            }
        }
        // first layer (only the inputs that were on)
        for i in 0..h1 {
            if s.a1[i] <= 0. {
                d1[i] = 0.;
            }
        }
        for (a, d) in g.b1.iter_mut().zip(&d1) {
            *a += d;
        }
        for &(i, xv) in &s.nz {
            let row = &mut g.w1[i * h1..(i + 1) * h1];
            for (g, d) in row.iter_mut().zip(&d1) {
                *g += xv * d;
            }
        }
    }
    loss
}

/// Adam over the whole network, with the gradient of a batch summed in place
pub struct Trainer {
    pub lr: f32,
    pub l2: f32,
    /// how much of what it learns towards is each seat's share of the final points, the rest being who won
    /// (0: who won alone). A win is one bit a game; the points say how close everyone came.
    pub soft: f32,
    /// how many threads share a batch (1: the plain loop)
    pub threads: usize,
    /// Shrink every weight a little each step, by this share of the rate (0: don't). Unlike `l2` it is kept out of
    /// the gradient. `l2` goes through Adam, which scales each weight's step by how large its gradients usually
    /// are: for a unit that is seldom on they are next to nothing, so the pull to zero is all there is and it
    /// is scaled up to a full step. The unit's weights go to zero and it never comes back: with l2 at 1e-5, 361
    /// of a 512-wide second layer's units were gone after 75,000 steps. (That thinning did no harm by itself:
    /// with the rate halved on stale checks, l2 off read a little worse on unseen games, 1.080 to 1.077.)
    pub wd: f32,
    /// an earlier network and how much of what is learned towards is its reading of each position (see `grad`)
    pub teacher: Option<(Net, f32)>,
    step: i32,
    g: Net,
    more: Vec<Net>,
    m: Net,
    v: Net,
}

fn zeros_like(n: &Net) -> Net {
    let z = |v: &Vec<f32>| vec![0f32; v.len()];
    Net { inputs: n.inputs, h1: n.h1, h2: n.h2, w1: z(&n.w1), b1: z(&n.b1), w2: z(&n.w2), b2: z(&n.b2), w3: z(&n.w3), b3: z(&n.b3) }
}

impl Trainer {
    pub fn new(net: &Net, lr: f32) -> Trainer {
        Trainer { lr, l2: 1e-6, wd: 0., soft: 0., teacher: None, threads: 1, step: 0, more: vec![], g: zeros_like(net), m: zeros_like(net), v: zeros_like(net) }
    }

    /// one step on a batch: returns the mean loss (cross-entropy of who won)
    pub fn train(&mut self, net: &mut Net, batch: &[&Sample]) -> f32 {
        let zero = |n: &mut Net| {
            for v in [&mut n.w1, &mut n.b1, &mut n.w2, &mut n.b2, &mut n.w3, &mut n.b3] {
                v.iter_mut().for_each(|x| *x = 0.);
            }
        };
        zero(&mut self.g);
        let threads = self.threads.clamp(1, batch.len().max(1));
        let teacher = self.teacher.as_ref().map(|(t, share)| (t, *share));
        let loss = if threads == 1 {
            grad(net, self.soft, teacher, batch, &mut self.g)
        } else {
            // the batch shared out between the threads, each summing into its own copy; the copies are then added
            // in order, so a given number of threads always gives the same result
            while self.more.len() < threads - 1 {
                self.more.push(zeros_like(net));
            }
            let per = batch.len().div_ceil(threads);
            let (soft, shared) = (self.soft, &*net);
            let mut parts = batch.chunks(per);
            let first = parts.next().unwrap();
            let g0 = &mut self.g;
            let mut loss = 0.;
            std::thread::scope(|sc| {
                let hands: Vec<_> = parts
                    .zip(self.more.iter_mut())
                    .map(|(part, g)| {
                        sc.spawn(move || {
                            flush_tiny();
                            zero(g);
                            grad(shared, soft, teacher, part, g)
                        })
                    })
                    .collect();
                loss = grad(shared, soft, teacher, first, g0);
                for h in hands {
                    loss += h.join().unwrap();
                }
            });
            for g in self.more.iter().take(threads - 1) {
                for (to, from) in [(&mut self.g.w1, &g.w1), (&mut self.g.b1, &g.b1), (&mut self.g.w2, &g.w2), (&mut self.g.b2, &g.b2), (&mut self.g.w3, &g.w3), (&mut self.g.b3, &g.b3)] {
                    for (a, b) in to.iter_mut().zip(from) {
                        *a += b;
                    }
                }
            }
            loss
        };
        // Adam
        self.step += 1;
        let (b1, b2, eps) = (0.9f32, 0.999f32, 1e-8f32);
        let c1 = 1. - b1.powi(self.step);
        let c2 = 1. - b2.powi(self.step);
        let adam = Adam { lr: self.lr, l2: self.l2, shrink: 1. - self.lr * self.wd, scale: 1. / batch.len() as f32, c1, c2, b1, b2, eps };
        let threads = self.threads.max(1);
        adam.run(&mut net.w1, &self.g.w1, &mut self.m.w1, &mut self.v.w1, true, threads);
        adam.run(&mut net.b1, &self.g.b1, &mut self.m.b1, &mut self.v.b1, false, 1);
        adam.run(&mut net.w2, &self.g.w2, &mut self.m.w2, &mut self.v.w2, false, threads);
        adam.run(&mut net.b2, &self.g.b2, &mut self.m.b2, &mut self.v.b2, false, 1);
        adam.run(&mut net.w3, &self.g.w3, &mut self.m.w3, &mut self.v.w3, false, 1);
        adam.run(&mut net.b3, &self.g.b3, &mut self.m.b3, &mut self.v.b3, false, 1);
        loss / batch.len() as f32
    }
}

/// one Adam step's constants
#[derive(Clone, Copy)]
struct Adam {
    lr: f32,
    l2: f32,
    shrink: f32,
    scale: f32,
    c1: f32,
    c2: f32,
    b1: f32,
    b2: f32,
    eps: f32,
}

impl Adam {
    /// the step over one run of weights. `sparse` (the first layer): weights whose gradient is exactly zero (inputs
    /// not seen in this batch) keep their moments and aren't nudged. Written without a branch, so it is done many
    /// weights at a time.
    fn part(self, w: &mut [f32], g: &[f32], m: &mut [f32], v: &mut [f32], sparse: bool) {
        let Adam { lr, l2, shrink, scale, c1, c2, b1, b2, eps } = self;
        for (((w, &g), m), v) in w.iter_mut().zip(g).zip(m.iter_mut()).zip(v.iter_mut()) {
            let gi = g * scale + l2 * *w;
            let mi = b1 * *m + (1. - b1) * gi;
            let vi = b2 * *v + (1. - b2) * gi * gi;
            let wi = *w * shrink - lr * (mi / c1) / ((vi / c2).sqrt() + eps);
            let keep = sparse && g == 0.;
            *m = if keep { *m } else { mi };
            *v = if keep { *v } else { vi };
            *w = if keep { *w } else { wi };
        }
    }

    /// the same, the weights shared out between threads (each weight's step depends on nothing but itself)
    fn run(self, w: &mut [f32], g: &[f32], m: &mut [f32], v: &mut [f32], sparse: bool, threads: usize) {
        if threads <= 1 || w.len() < 1 << 16 {
            return self.part(w, g, m, v, sparse);
        }
        let per = w.len().div_ceil(threads);
        std::thread::scope(|sc| {
            for (((w, g), m), v) in w.chunks_mut(per).zip(g.chunks(per)).zip(m.chunks_mut(per)).zip(v.chunks_mut(per)) {
                sc.spawn(move || {
                    flush_tiny();
                    self.part(w, g, m, v, sparse)
                });
            }
        });
    }
}
