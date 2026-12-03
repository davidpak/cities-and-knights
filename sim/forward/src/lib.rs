//! The network's forward pass (see ../../src/nn.rs), built for WebAssembly with its four-abreast arithmetic:
//!
//!   cd sim/forward && cargo build --release && cp target/wasm32-unknown-unknown/release/tp_forward.wasm ../../train/forward.wasm
//!
//! It owns nothing: train/net.ts lays the weights out in the module's memory (from `__heap_base` on) and passes
//! where each part is. The second layer's weights come turned (`w2t`: row i is the weights *from* unit i), so both
//! wide layers are "add a row, scaled" and only the units that are on cost anything.
#![no_std]

use core::slice::{from_raw_parts, from_raw_parts_mut};

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    loop {}
}

#[inline(always)]
fn add_scaled(to: &mut [f32], row: &[f32], v: f32) {
    for (a, w) in to.iter_mut().zip(row) {
        *a += v * *w;
    }
}

/// the four logits of position `x`, written to `out` (`a1` and `a2` are room to work in, h1 and h2 long)
///
/// # Safety
/// every pointer must be to as many f32 as its layer holds, inside this module's memory
#[no_mangle]
pub unsafe extern "C" fn forward(
    w1: *const f32, b1: *const f32, w2t: *const f32, b2: *const f32, w3: *const f32, b3: *const f32,
    x: *const f32, a1: *mut f32, a2: *mut f32, out: *mut f32, inputs: usize, h1: usize, h2: usize,
) {
    let (x, a1, a2, out) = (from_raw_parts(x, inputs), from_raw_parts_mut(a1, h1), from_raw_parts_mut(a2, h2), from_raw_parts_mut(out, 4));
    a1.copy_from_slice(from_raw_parts(b1, h1));
    for (i, &v) in x.iter().enumerate() {
        if v != 0. {
            add_scaled(a1, from_raw_parts(w1.add(i * h1), h1), v);
        }
    }
    a2.copy_from_slice(from_raw_parts(b2, h2));
    for (i, &v) in a1.iter().enumerate() {
        if v > 0. {
            add_scaled(a2, from_raw_parts(w2t.add(i * h2), h2), v);
        }
    }
    for (k, o) in out.iter_mut().enumerate() {
        let row = from_raw_parts(w3.add(k * h2), h2);
        let mut z = *b3.add(k);
        for (&v, &w) in a2.iter().zip(row) {
            if v > 0. {
                z += v * w;
            }
        }
        *o = z;
    }
}
