//! Learn from games already played (train/games.ts writes them): who went on to win, from each position kept.
//!
//!   cargo run --release --bin learn -- --data a.bin,b.bin --out runs/league/next.net [--from runs/league/best.net]
//!                                      [--points 0.5]
//!
//! The last part of the newest file is held back, never learned from: the loss on it says how well the network
//! predicts games it hasn't seen (1.386 is knowing nothing, in a four-player game). It learns for as long as that
//! loss keeps falling, and no longer (--epochs is the most passes it may take).
//! With --points b it learns towards a blend: who won, and (a share b) each seat's part of the final points.
//! With --schedule cosine the rate follows a fixed curve instead (up over the first twentieth, then down a half-cosine
//! to nothing over --epochs passes) and every pass is taken; the network kept is still the best on the held-back games.
//! --features n --symmetry file.json: positions of another size (the expansion's: train/knights.ts, sim/ksymmetry.json).
//! --teacher old.net --distil 0.5: half of what it learns towards is an earlier network's reading of each position.
//! --l2 pulls the weights towards zero through the gradient; --wd shrinks them directly (see nn.rs: `wd`).
//! Prints a JSON line: {"samples":n,"steps":s,"loss":l,"holdoutBefore":a,"holdout":b,"secs":t}

use std::time::Instant;
use tp_sim::encode::FEATURES;
use tp_sim::nn::{flush_tiny, loss, Net, Sample, Trainer};
use tp_sim::Pick;

fn sample(c: &[u8], inputs: usize) -> Sample {
    Sample { x: c[..inputs].to_vec(), winner: c[inputs], players: c[inputs + 1], pts: [c[inputs + 2], c[inputs + 3], c[inputs + 4], c[inputs + 5]] }
}

/// The positions to learn from, each kept as what is non-zero in it (about one input in eight): a third of the
/// memory of keeping them whole, which is what decides how many games fit.
#[derive(Default)]
struct Store {
    /// where each position's entries end
    end: Vec<u64>,
    idx: Vec<u16>,
    val: Vec<u8>,
    /// who won, how many played, each seat's final points
    rest: Vec<[u8; 6]>,
}

impl Store {
    fn len(&self) -> usize {
        self.rest.len()
    }
    fn push(&mut self, c: &[u8], inputs: usize) {
        for (i, &q) in c[..inputs].iter().enumerate() {
            if q != 0 {
                self.idx.push(i as u16);
                self.val.push(q);
            }
        }
        self.end.push(self.idx.len() as u64);
        self.rest.push(c[inputs..inputs + 6].try_into().unwrap());
    }
    /// position k written into `t`, each input moved to where `to` sends it (a turn or mirror of the board)
    fn turned(&self, k: usize, to: &[u16], t: &mut Sample) {
        t.x.fill(0);
        let from = if k == 0 { 0 } else { self.end[k - 1] as usize };
        for e in from..self.end[k] as usize {
            t.x[to[self.idx[e] as usize] as usize] = self.val[e];
        }
        let r = self.rest[k];
        (t.winner, t.players, t.pts) = (r[0], r[1], [r[2], r[3], r[4], r[5]]);
    }
}

fn read(path: &str, rec: usize) -> Vec<u8> {
    let bytes = std::fs::read(path).unwrap_or_else(|e| panic!("{path}: {e}"));
    assert!(bytes.len() % rec == 0, "{path}: not a samples file");
    bytes
}

fn main() {
    let (mut data, mut out, mut from) = (String::new(), String::from("runs/league/next.net"), String::new());
    let (mut hidden, mut epochs, mut lr, mut batch, mut l2, mut hold) = (256usize, 12f32, 3e-4f32, 256usize, 1e-5f32, 0.05f32);
    let mut points = 0f32;
    let mut schedule = String::from("stale");
    let mut wd = 0f32;
    let (mut inputs, mut symmetry) = (FEATURES, String::new());
    let (mut teacher, mut distil) = (String::new(), 0.5f32);
    let mut threads = std::thread::available_parallelism().map_or(1, |n| n.get());
    let v: Vec<String> = std::env::args().collect();
    let mut i = 1;
    while i + 1 < v.len() {
        let x = &v[i + 1];
        match v[i].as_str() {
            "--data" => data = x.clone(),
            "--out" => out = x.clone(),
            "--from" => from = x.clone(),
            "--hidden" => hidden = x.parse().unwrap(),
            "--epochs" => epochs = x.parse().unwrap(),
            "--lr" => lr = x.parse().unwrap(),
            "--batch" => batch = x.parse().unwrap(),
            "--l2" => l2 = x.parse().unwrap(),
            "--holdout" => hold = x.parse().unwrap(),
            "--points" => points = x.parse().unwrap(),
            "--schedule" => schedule = x.clone(),
            "--wd" => wd = x.parse().unwrap(),
            "--features" => inputs = x.parse().unwrap(),
            "--symmetry" => symmetry = x.clone(),
            "--teacher" => teacher = x.clone(),
            "--distil" => distil = x.parse().unwrap(),
            "--threads" => threads = x.parse().unwrap(),
            other => panic!("unknown option {other}"),
        }
        i += 2;
    }
    flush_tiny();
    let t0 = Instant::now();
    let files: Vec<&str> = data.split(',').filter(|s| !s.is_empty()).collect();
    assert!(!files.is_empty(), "--data a.bin,b.bin");
    let rec = inputs + 6;
    let mut all = Store::default();
    let mut held: Vec<Sample> = vec![];
    for (k, f) in files.iter().enumerate() {
        let bytes = read(f, rec);
        let n = bytes.len() / rec;
        let keep = if k + 1 == files.len() { n - ((n as f32 * hold) as usize).min(n) } else { n };
        for (i, c) in bytes.chunks(rec).enumerate() {
            if i < keep {
                all.push(c, inputs);
            } else {
                held.push(sample(c, inputs));
            }
        }
    }
    let mut net = if from.is_empty() { Net::new(inputs, hidden, hidden, 20261202) } else { Net::load(&from).unwrap_or_else(|e| panic!("{from}: {e}")) };
    let before = loss(&net, &held);
    let mut trainer = Trainer::new(&net, lr);
    trainer.l2 = l2;
    trainer.wd = wd;
    trainer.soft = points;
    if !teacher.is_empty() {
        let t = Net::load(&teacher).unwrap_or_else(|e| panic!("{teacher}: {e}"));
        assert!(t.inputs == inputs, "the teacher reads positions of another size");
        trainer.teacher = Some((t, distil));
    }
    trainer.threads = threads;
    // Learn until it stops getting better at games it hasn't seen: after each fifth of a pass through the positions
    // the held-back games are tried; the best network so far is the one kept. Three tries in a row without a gain
    // (the rate halved after each) and it stops: beyond that it would be learning these boards by heart.
    let steps = ((all.len() as f32 * epochs) / batch as f32).ceil() as usize;
    let check = ((all.len() as f32 * 0.2) / batch as f32).ceil().max(1.) as usize;
    let mut pick = Pick(0x51ED_270B ^ all.len() as u64);
    // (each position is seen turned or mirrored at random, one of the board's twelve symmetries: the same position)
    let syms: Vec<Vec<usize>> = if symmetry.is_empty() {
        serde_json::from_str(include_str!("../../symmetry.json")).expect("symmetry.json")
    } else {
        serde_json::from_str(&std::fs::read_to_string(&symmetry).unwrap_or_else(|e| panic!("{symmetry}: {e}"))).expect("the symmetry file")
    };
    assert!(syms.iter().all(|m| m.len() == inputs), "the symmetries are not over {inputs} inputs");
    // (a symmetry says where each input of the turned position comes from; kept the other way round, where each goes)
    let syms: Vec<Vec<u16>> = syms
        .iter()
        .map(|map| {
            let mut to = vec![0u16; inputs];
            for (i, &from) in map.iter().enumerate() {
                to[from] = i as u16;
            }
            to
        })
        .collect();
    let mut turned: Vec<Sample> = (0..batch).map(|_| Sample { x: vec![0; inputs], winner: 0, players: 4, pts: [0; 4] }).collect();
    let (mut sum, mut n) = (0f32, 0usize);
    let (mut best, mut best_loss, mut best_train, mut stale, mut done) = (net.clone(), before, f32::NAN, 0, 0usize);
    assert!(schedule == "stale" || schedule == "cosine", "--schedule stale|cosine");
    let cosine = schedule == "cosine";
    let warm = (steps / 20).max(1);
    for step in 0..steps {
        if cosine {
            let t = step as f32 / steps as f32;
            trainer.lr = lr * if step < warm { (step + 1) as f32 / warm as f32 } else { 0.5 * (1. + (std::f32::consts::PI * t).cos()) };
        }
        for t in turned.iter_mut() {
            let k = pick.below(all.len());
            all.turned(k, &syms[pick.below(syms.len())], t);
        }
        let b: Vec<&Sample> = turned.iter().collect();
        sum += trainer.train(&mut net, &b);
        n += 1;
        done = step + 1;
        if done % check == 0 || done == steps {
            let h = if held.is_empty() { sum / n as f32 } else { loss(&net, &held) };
            eprintln!("  {:.1} passes: loss {:.4}, on unseen games {h:.4}", done as f32 * batch as f32 / all.len() as f32, sum / n as f32);
            if h < best_loss || (held.is_empty() && done == steps) {
                (best, best_loss, best_train, stale) = (net.clone(), h, sum / n as f32, 0);
            } else if !cosine {
                stale += 1;
                trainer.lr *= 0.5;
                if stale >= 3 {
                    break;
                }
            }
            (sum, n) = (0., 0);
        }
    }
    let (net, after, steps, sum, n) = (best, best_loss, done, best_train, 1usize);
    if let Some(dir) = std::path::Path::new(&out).parent() {
        std::fs::create_dir_all(dir).ok();
    }
    net.save(&out).unwrap();
    println!("{}", serde_json::json!({ "samples": all.len(), "held": held.len(), "steps": steps, "loss": sum / n.max(1) as f32, "holdoutBefore": before, "holdout": after, "secs": t0.elapsed().as_secs_f64() }));
}
