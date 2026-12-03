/**
 * The network's forward pass in TypeScript, reading the .net file format written by sim/src/nn.rs (Net::save):
 * the magic "TPNET1", three u32 (inputs, h1, h2), then w1, b1, w2, b2, w3, b3 as little-endian f32.
 * Weights are kept as Float32Array so the loaded values are the exact f32 the trainer wrote; the matmuls run in
 * double and are close enough that move choices match the Rust agent (train/enc-parity.ts checks the values agree).
 */
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const OUT = 4

export type Net = {
  inputs: number
  h1: number
  h2: number
  w1: Float32Array
  b1: Float32Array
  w2: Float32Array
  b2: Float32Array
  w3: Float32Array
  b3: Float32Array
  /** more networks whose judgement is averaged with this one's (a path of several files joined by "+") */
  also?: Net[]
  /** w2 turned on its side (by input), and the two layers' working space: made on first use */
  work?: { w2t: Float32Array; a1: Float32Array; a2: Float64Array }
  /** the same pass in WebAssembly (sim/forward), the weights laid out in its memory: `false` when it can't be had */
  fast?: { run: () => void; x: Float32Array; out: Float32Array } | false
}

/**
 * The pass in WebAssembly, four numbers at a time (train/forward.wasm, built from sim/forward): about five times
 * as quick as the loops below, and what decides how many games an hour get played. Its sums are in single
 * precision where the loops' are in double, so values differ in the seventh decimal. TP_PLAIN=1 turns it off.
 */
const wasmPath = fileURLToPath(new URL('./forward.wasm', import.meta.url))
let wasmModule: WebAssembly.Module | null | undefined
function fast(net: Net): Net['fast'] {
  if (wasmModule === undefined) {
    try {
      wasmModule = process.env.TP_PLAIN || !existsSync(wasmPath) ? null : new WebAssembly.Module(readFileSync(wasmPath))
    } catch {
      wasmModule = null
    }
  }
  if (!wasmModule) return false
  const { inputs, h1, h2, w1, w2, w3 } = net
  // Units that do nothing are left out (training with --l2 fades many away): a second-layer unit must be fed by
  // something and read by something, a first-layer unit read by a second-layer unit that is kept. A unit nothing
  // feeds is a constant, added to the last layer's biases. Weights under 1e-20 count as nothing throughout:
  // left in, each one sends the arithmetic down the processor's slow path for numbers that small.
  const TINY = 1e-20
  const some = (n: number, f: (i: number) => number) => {
    for (let i = 0; i < n; i++) if (Math.abs(f(i)) >= TINY) return true
    return false
  }
  const all2 = Array.from({ length: h2 }, (_, j) => j)
  const fed = all2.map((j) => some(h1, (i) => w2[j * h1 + i]))
  const read = all2.map((j) => some(OUT, (k) => w3[k * h2 + j]))
  const keep2 = all2.filter((j) => fed[j] && read[j])
  const keep1 = Array.from({ length: h1 }, (_, i) => i).filter((i) => keep2.some((j) => Math.abs(w2[j * h1 + i]) >= TINY))
  const [n1, n2] = [keep1.length, keep2.length]
  const flush = (v: number) => (Math.abs(v) >= TINY ? v : 0)
  const b3 = Float32Array.from(net.b3)
  for (const j of all2) if (!fed[j] && read[j] && net.b2[j] > 0) for (let k = 0; k < OUT; k++) b3[k] += net.b2[j] * w3[k * h2 + j]

  const ex = new WebAssembly.Instance(wasmModule).exports as unknown as { memory: WebAssembly.Memory; forward: (...at: number[]) => void }
  // the weights and the working room go after whatever the module starts with
  const parts = [inputs * n1, n1, n1 * n2, n2, OUT * n2, OUT, inputs, n1, n2, OUT]
  const base = ex.memory.buffer.byteLength
  ex.memory.grow(Math.ceil((parts.reduce((a, b) => a + b, 0) * 4) / 65536))
  const at: number[] = []
  let o = base
  for (const n of parts) {
    at.push(o)
    o += n * 4
  }
  const mem = new Float32Array(ex.memory.buffer)
  const [W1, B1, W2T, B2, W3, B3] = at.map((x) => x / 4)
  for (let i = 0; i < inputs; i++) keep1.forEach((u, a) => (mem[W1 + i * n1 + a] = flush(w1[i * h1 + u])))
  keep1.forEach((u, a) => (mem[B1 + a] = net.b1[u]))
  keep1.forEach((u, a) => keep2.forEach((j, b) => (mem[W2T + a * n2 + b] = flush(w2[j * h1 + u]))))
  keep2.forEach((j, b) => (mem[B2 + b] = net.b2[j]))
  for (let k = 0; k < OUT; k++) keep2.forEach((j, b) => (mem[W3 + k * n2 + b] = flush(w3[k * h2 + j])))
  mem.set(b3, B3)
  return { run: () => ex.forward(...at, inputs, n1, n2), x: mem.subarray(at[6] / 4, at[6] / 4 + inputs), out: mem.subarray(at[9] / 4, at[9] / 4 + OUT) }
}

export function loadNet(path: string): Net {
  if (path.includes('+')) {
    const [first, ...rest] = path.split('+').map(loadNet)
    return { ...first, also: rest }
  }
  const buf = readFileSync(path)
  if (buf.toString('latin1', 0, 6) !== 'TPNET1') throw new Error(`${path}: not a network file`)
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const inputs = dv.getUint32(6, true)
  const h1 = dv.getUint32(10, true)
  const h2 = dv.getUint32(14, true)
  let at = 18
  const take = (len: number) => {
    const a = new Float32Array(len)
    for (let i = 0; i < len; i++) {
      a[i] = dv.getFloat32(at, true)
      at += 4
    }
    return a
  }
  const w1 = take(inputs * h1)
  const b1 = take(h1)
  const w2 = take(h2 * h1)
  const b2 = take(h2)
  const w3 = take(OUT * h2)
  const b3 = take(OUT)
  return { inputs, h1, h2, w1, b1, w2, b2, w3, b3 }
}

/** the four logits (who wins: me, the next player, ...). x is dense but mostly zero, and so is the first layer once
 *  it has fired: only what is non-zero does work. (The sums run in the same order as the plain loops would, so the
 *  values are the same to the last bit.) */
export function forward(net: Net, x: Float32Array): Float32Array {
  if (net.fast === undefined) net.fast = fast(net)
  if (net.fast) {
    net.fast.x.set(x)
    net.fast.run()
    return net.fast.out
  }
  const { h1, h2, w1, b1, b2, w3, b3 } = net
  if (!net.work) {
    const w2t = new Float32Array(h1 * h2)
    for (let j = 0; j < h2; j++) for (let i = 0; i < h1; i++) w2t[i * h2 + j] = net.w2[j * h1 + i]
    net.work = { w2t, a1: new Float32Array(h1), a2: new Float64Array(h2) }
  }
  const { w2t, a1, a2 } = net.work
  a1.set(b1)
  for (let i = 0; i < x.length; i++) {
    const v = x[i]
    if (v === 0) continue
    const base = i * h1
    for (let j = 0; j < h1; j++) a1[j] += v * w1[base + j]
  }
  for (let j = 0; j < h2; j++) a2[j] = b2[j]
  for (let i = 0; i < h1; i++) {
    const v = a1[i]
    if (!(v > 0)) continue
    const base = i * h2
    for (let j = 0; j < h2; j++) a2[j] += v * w2t[base + j]
  }
  const out = new Float32Array(OUT)
  for (let k = 0; k < OUT; k++) {
    const base = k * h2
    let z = b3[k]
    for (let i = 0; i < h2; i++) {
      const v = Math.fround(a2[i])
      if (v > 0) z += v * w3[base + i]
    }
    out[k] = z
  }
  return out
}

export function softmax(z: Float32Array, players: number): number[] {
  let m = -Infinity
  for (let k = 0; k < players; k++) m = Math.max(m, z[k])
  const p = new Array<number>(players)
  let s = 0
  for (let k = 0; k < players; k++) {
    p[k] = Math.exp(z[k] - m)
    s += p[k]
  }
  for (let k = 0; k < players; k++) p[k] /= s
  return p
}

/** the chance that the one who sees (slot 0) wins, among `players` players */
export function value(net: Net, x: Float32Array, players: number): number {
  let v = softmax(forward(net, x), players)[0]
  if (!net.also) return v
  for (const n of net.also) v += softmax(forward(n, x), players)[0]
  return v / (net.also.length + 1)
}
