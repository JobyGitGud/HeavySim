#![cfg_attr(target_arch = "wasm32", no_std)]

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

const MAX_BOXES: usize = 256;
const BOX_STRIDE: usize = 6;
const MAX_RAMPS: usize = 64;
const RAMP_STRIDE: usize = 12;
const MAX_ENEMIES: usize = 64;
const ENEMY_CYL_STRIDE: usize = 5;
const ENEMY_STEP_STRIDE: usize = 10;

static mut BOX_BUF: [f32; MAX_BOXES * BOX_STRIDE] = [0.0; MAX_BOXES * BOX_STRIDE];
static mut BOX_COUNT: usize = 0;

static mut RAMP_BUF: [f32; MAX_RAMPS * RAMP_STRIDE] = [0.0; MAX_RAMPS * RAMP_STRIDE];
static mut RAMP_COUNT: usize = 0;

static mut ENEMY_CYL_BUF: [f32; MAX_ENEMIES * ENEMY_CYL_STRIDE] =
    [0.0; MAX_ENEMIES * ENEMY_CYL_STRIDE];
static mut ENEMY_STEP_BUF: [f32; MAX_ENEMIES * ENEMY_STEP_STRIDE] =
    [0.0; MAX_ENEMIES * ENEMY_STEP_STRIDE];

static mut RAY_OUT: [f32; 4] = [0.0; 4];

#[inline(always)]
fn f32_abs(x: f32) -> f32 {
    if x < 0.0 { -x } else { x }
}

#[inline(always)]
fn f32_sqrt(x: f32) -> f32 {
    if x <= 0.0 {
        return 0.0;
    }
    #[cfg(target_arch = "wasm32")]
    {
        let mut g = f32::from_bits((x.to_bits() >> 1) + 0x1fc0_0000);
        g = 0.5 * (g + x / g);
        g = 0.5 * (g + x / g);
        g = 0.5 * (g + x / g);
        0.5 * (g + x / g)
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        x.sqrt()
    }
}

#[inline(always)]
fn clamp_f32(v: f32, lo: f32, hi: f32) -> f32 {
    if v < lo {
        lo
    } else if v > hi {
        hi
    } else {
        v
    }
}

#[no_mangle]
pub extern "C" fn box_buf_ptr() -> *mut f32 {
    core::ptr::addr_of_mut!(BOX_BUF) as *mut f32
}

#[no_mangle]
pub extern "C" fn ramp_buf_ptr() -> *mut f32 {
    core::ptr::addr_of_mut!(RAMP_BUF) as *mut f32
}

#[no_mangle]
pub extern "C" fn enemy_cyl_buf_ptr() -> *mut f32 {
    core::ptr::addr_of_mut!(ENEMY_CYL_BUF) as *mut f32
}

#[no_mangle]
pub extern "C" fn enemy_step_buf_ptr() -> *mut f32 {
    core::ptr::addr_of_mut!(ENEMY_STEP_BUF) as *mut f32
}

#[no_mangle]
pub extern "C" fn ray_out_ptr() -> *const f32 {
    core::ptr::addr_of!(RAY_OUT) as *const f32
}

#[no_mangle]
pub extern "C" fn set_box_count(count: usize) {
    let clamped = if count > MAX_BOXES { MAX_BOXES } else { count };
    unsafe {
        BOX_COUNT = clamped;
    }
}

#[no_mangle]
pub extern "C" fn finalize_ramps(count: usize) {
    let clamped = if count > MAX_RAMPS { MAX_RAMPS } else { count };
    unsafe {
        RAMP_COUNT = clamped;
        for i in 0..clamped {
            let o = i * RAMP_STRIDE;
            let min_x = RAMP_BUF[o];
            let max_x = RAMP_BUF[o + 1];
            let min_z = RAMP_BUF[o + 2];
            let max_z = RAMP_BUF[o + 3];
            let low_y = RAMP_BUF[o + 5];
            let high_y = RAMP_BUF[o + 6];
            let dir_code = RAMP_BUF[o + 7] as i32;
            let rise = high_y - low_y;

            let (snx, sny, snz, sd) = if dir_code == 0 {
                let run = (max_x - min_x).max(0.001);
                let slope = rise / run;
                let inv = 1.0 / f32_sqrt(slope * slope + 1.0);
                let nx = -slope * inv;
                let ny = inv;
                (nx, ny, 0.0, nx * min_x + ny * low_y)
            } else if dir_code == 1 {
                let run = (max_x - min_x).max(0.001);
                let slope = rise / run;
                let inv = 1.0 / f32_sqrt(slope * slope + 1.0);
                let nx = slope * inv;
                let ny = inv;
                (nx, ny, 0.0, nx * max_x + ny * low_y)
            } else if dir_code == 2 {
                let run = (max_z - min_z).max(0.001);
                let slope = rise / run;
                let inv = 1.0 / f32_sqrt(slope * slope + 1.0);
                let nz = -slope * inv;
                let ny = inv;
                (0.0, ny, nz, nz * min_z + ny * low_y)
            } else {
                let run = (max_z - min_z).max(0.001);
                let slope = rise / run;
                let inv = 1.0 / f32_sqrt(slope * slope + 1.0);
                let nz = slope * inv;
                let ny = inv;
                (0.0, ny, nz, nz * max_z + ny * low_y)
            };

            RAMP_BUF[o + 8] = snx;
            RAMP_BUF[o + 9] = sny;
            RAMP_BUF[o + 10] = snz;
            RAMP_BUF[o + 11] = sd;
        }
    }
}

#[inline(always)]
fn ramp_surface_y(o: usize, x: f32, z: f32) -> f32 {
    unsafe {
        let min_x = RAMP_BUF[o];
        let max_x = RAMP_BUF[o + 1];
        let min_z = RAMP_BUF[o + 2];
        let max_z = RAMP_BUF[o + 3];
        let low_y = RAMP_BUF[o + 5];
        let high_y = RAMP_BUF[o + 6];
        let dir_code = RAMP_BUF[o + 7] as i32;
        let t = if dir_code == 0 {
            (x - min_x) / (max_x - min_x).max(0.001)
        } else if dir_code == 1 {
            (max_x - x) / (max_x - min_x).max(0.001)
        } else if dir_code == 2 {
            (z - min_z) / (max_z - min_z).max(0.001)
        } else {
            (max_z - z) / (max_z - min_z).max(0.001)
        };
        low_y + clamp_f32(t, 0.0, 1.0) * (high_y - low_y)
    }
}

#[inline(always)]
fn ray_box(
    ox: f32,
    oy: f32,
    oz: f32,
    dx: f32,
    dy: f32,
    dz: f32,
    max_dist: f32,
    min_x: f32,
    max_x: f32,
    min_y: f32,
    max_y: f32,
    min_z: f32,
    max_z: f32,
) -> Option<(f32, f32, f32, f32)> {
    let mut t_min = 0.0f32;
    let mut t_max = max_dist;
    let mut hit_nx = 0.0f32;
    let mut hit_ny = 0.0f32;
    let mut hit_nz = 0.0f32;

    if f32_abs(dx) < 1e-8 {
        if ox < min_x || ox > max_x {
            return None;
        }
    } else {
        let inv = 1.0 / dx;
        let mut t1 = (min_x - ox) * inv;
        let mut t2 = (max_x - ox) * inv;
        let mut nx = -1.0f32;
        if t1 > t2 {
            let tmp = t1;
            t1 = t2;
            t2 = tmp;
            nx = 1.0;
        }
        if t1 > t_min {
            t_min = t1;
            hit_nx = nx;
            hit_ny = 0.0;
            hit_nz = 0.0;
        }
        if t2 < t_max {
            t_max = t2;
        }
        if t_min > t_max {
            return None;
        }
    }

    if f32_abs(dy) < 1e-8 {
        if oy < min_y || oy > max_y {
            return None;
        }
    } else {
        let inv = 1.0 / dy;
        let mut t1 = (min_y - oy) * inv;
        let mut t2 = (max_y - oy) * inv;
        let mut ny = -1.0f32;
        if t1 > t2 {
            let tmp = t1;
            t1 = t2;
            t2 = tmp;
            ny = 1.0;
        }
        if t1 > t_min {
            t_min = t1;
            hit_nx = 0.0;
            hit_ny = ny;
            hit_nz = 0.0;
        }
        if t2 < t_max {
            t_max = t2;
        }
        if t_min > t_max {
            return None;
        }
    }

    if f32_abs(dz) < 1e-8 {
        if oz < min_z || oz > max_z {
            return None;
        }
    } else {
        let inv = 1.0 / dz;
        let mut t1 = (min_z - oz) * inv;
        let mut t2 = (max_z - oz) * inv;
        let mut nz = -1.0f32;
        if t1 > t2 {
            let tmp = t1;
            t1 = t2;
            t2 = tmp;
            nz = 1.0;
        }
        if t1 > t_min {
            t_min = t1;
            hit_nx = 0.0;
            hit_ny = 0.0;
            hit_nz = nz;
        }
        if t2 < t_max {
            t_max = t2;
        }
        if t_min > t_max {
            return None;
        }
    }

    if t_min < 0.0 || t_min > max_dist {
        return None;
    }
    Some((t_min, hit_nx, hit_ny, hit_nz))
}

#[inline(always)]
fn clip_halfspace(
    ox: f32,
    oy: f32,
    oz: f32,
    dx: f32,
    dy: f32,
    dz: f32,
    nx: f32,
    ny: f32,
    nz: f32,
    d: f32,
    cp_min: &mut f32,
    cp_max: &mut f32,
    cp_nx: &mut f32,
    cp_ny: &mut f32,
    cp_nz: &mut f32,
) -> bool {
    let denom = nx * dx + ny * dy + nz * dz;
    let dist = d - (nx * ox + ny * oy + nz * oz);
    if f32_abs(denom) < 1e-8 {
        return dist >= 0.0;
    }
    let t = dist / denom;
    if denom < 0.0 {
        if t > *cp_min {
            *cp_min = t;
            *cp_nx = nx;
            *cp_ny = ny;
            *cp_nz = nz;
        }
    } else if t < *cp_max {
        *cp_max = t;
    }
    *cp_min <= *cp_max
}

#[inline(always)]
fn ray_ramp(
    ox: f32,
    oy: f32,
    oz: f32,
    dx: f32,
    dy: f32,
    dz: f32,
    max_dist: f32,
    o: usize,
) -> Option<(f32, f32, f32, f32)> {
    unsafe {
        let min_x = RAMP_BUF[o];
        let max_x = RAMP_BUF[o + 1];
        let min_z = RAMP_BUF[o + 2];
        let max_z = RAMP_BUF[o + 3];
        let base_y = RAMP_BUF[o + 4];
        let snx = RAMP_BUF[o + 8];
        let sny = RAMP_BUF[o + 9];
        let snz = RAMP_BUF[o + 10];
        let sd = RAMP_BUF[o + 11];

        let mut cp_min = 0.0f32;
        let mut cp_max = max_dist;
        let mut cp_nx = 0.0f32;
        let mut cp_ny = 1.0f32;
        let mut cp_nz = 0.0f32;

        if !clip_halfspace(ox, oy, oz, dx, dy, dz, -1.0, 0.0, 0.0, -min_x, &mut cp_min, &mut cp_max, &mut cp_nx, &mut cp_ny, &mut cp_nz) {
            return None;
        }
        if !clip_halfspace(ox, oy, oz, dx, dy, dz, 1.0, 0.0, 0.0, max_x, &mut cp_min, &mut cp_max, &mut cp_nx, &mut cp_ny, &mut cp_nz) {
            return None;
        }
        if !clip_halfspace(ox, oy, oz, dx, dy, dz, 0.0, 0.0, -1.0, -min_z, &mut cp_min, &mut cp_max, &mut cp_nx, &mut cp_ny, &mut cp_nz) {
            return None;
        }
        if !clip_halfspace(ox, oy, oz, dx, dy, dz, 0.0, 0.0, 1.0, max_z, &mut cp_min, &mut cp_max, &mut cp_nx, &mut cp_ny, &mut cp_nz) {
            return None;
        }
        if !clip_halfspace(ox, oy, oz, dx, dy, dz, 0.0, -1.0, 0.0, -base_y, &mut cp_min, &mut cp_max, &mut cp_nx, &mut cp_ny, &mut cp_nz) {
            return None;
        }
        if !clip_halfspace(ox, oy, oz, dx, dy, dz, snx, sny, snz, sd, &mut cp_min, &mut cp_max, &mut cp_nx, &mut cp_ny, &mut cp_nz) {
            return None;
        }

        if cp_min < 0.0 || cp_min > max_dist {
            return None;
        }
        Some((cp_min, cp_nx, cp_ny, cp_nz))
    }
}

#[no_mangle]
pub extern "C" fn raycast_world(
    ox: f32,
    oy: f32,
    oz: f32,
    dx: f32,
    dy: f32,
    dz: f32,
    max_dist: f32,
    include_floor: i32,
) -> i32 {
    let mut best_t = max_dist;
    let mut found = false;
    let mut bnx = 0.0f32;
    let mut bny = 0.0f32;
    let mut bnz = 0.0f32;

    unsafe {
        let n_boxes = BOX_COUNT;
        for i in 0..n_boxes {
            let o = i * BOX_STRIDE;
            if let Some((t, nx, ny, nz)) = ray_box(
                ox,
                oy,
                oz,
                dx,
                dy,
                dz,
                best_t,
                BOX_BUF[o],
                BOX_BUF[o + 1],
                BOX_BUF[o + 2],
                BOX_BUF[o + 3],
                BOX_BUF[o + 4],
                BOX_BUF[o + 5],
            ) {
                if t < best_t {
                    best_t = t;
                    bnx = nx;
                    bny = ny;
                    bnz = nz;
                    found = true;
                }
            }
        }

        let n_ramps = RAMP_COUNT;
        for i in 0..n_ramps {
            let o = i * RAMP_STRIDE;
            if let Some((t, nx, ny, nz)) = ray_ramp(ox, oy, oz, dx, dy, dz, best_t, o) {
                if t < best_t {
                    best_t = t;
                    bnx = nx;
                    bny = ny;
                    bnz = nz;
                    found = true;
                }
            }
        }

        if include_floor != 0 && dy < -1e-6 && oy > 0.0 {
            let t_floor = -oy / dy;
            if t_floor >= 0.0 && t_floor < best_t {
                best_t = t_floor;
                bnx = 0.0;
                bny = 1.0;
                bnz = 0.0;
                found = true;
            }
        }

        RAY_OUT[0] = best_t;
        RAY_OUT[1] = bnx;
        RAY_OUT[2] = bny;
        RAY_OUT[3] = bnz;
    }

    if found { 1 } else { 0 }
}

#[no_mangle]
pub extern "C" fn raycast_enemies(
    ox: f32,
    oy: f32,
    oz: f32,
    dx: f32,
    dy: f32,
    dz: f32,
    max_dist: f32,
    enemy_count: usize,
) -> i32 {
    let count = if enemy_count > MAX_ENEMIES {
        MAX_ENEMIES
    } else {
        enemy_count
    };
    let mut best_t = max_dist;
    let mut best_idx: i32 = -1;
    let a = dx * dx + dz * dz;

    unsafe {
        for i in 0..count {
            let o = i * ENEMY_CYL_STRIDE;
            let ex = ENEMY_CYL_BUF[o];
            let ey = ENEMY_CYL_BUF[o + 1];
            let ez = ENEMY_CYL_BUF[o + 2];
            let hit_r = ENEMY_CYL_BUF[o + 3];
            let height = ENEMY_CYL_BUF[o + 4];

            let rx = ox - ex;
            let rz = oz - ez;
            let b = 2.0 * (rx * dx + rz * dz);
            let c = rx * rx + rz * rz - hit_r * hit_r;

            let (t_cyl_min, t_cyl_max) = if a > 1e-8 {
                let disc = b * b - 4.0 * a * c;
                if disc < 0.0 {
                    continue;
                }
                let s = f32_sqrt(disc);
                let inv2a = 0.5 / a;
                ((-b - s) * inv2a, (-b + s) * inv2a)
            } else {
                if c > 0.0 {
                    continue;
                }
                (f32::NEG_INFINITY, f32::INFINITY)
            };

            let min_y = ey;
            let max_y = ey + height;
            let (t_y_min, t_y_max) = if f32_abs(dy) > 1e-8 {
                let inv = 1.0 / dy;
                let mut ty1 = (min_y - oy) * inv;
                let mut ty2 = (max_y - oy) * inv;
                if ty1 > ty2 {
                    let tmp = ty1;
                    ty1 = ty2;
                    ty2 = tmp;
                }
                (ty1, ty2)
            } else {
                if oy < min_y || oy > max_y {
                    continue;
                }
                (f32::NEG_INFINITY, f32::INFINITY)
            };

            let t_enter = if t_cyl_min > t_y_min { t_cyl_min } else { t_y_min };
            let t_exit = if t_cyl_max < t_y_max { t_cyl_max } else { t_y_max };
            if t_enter > t_exit || t_exit < 0.0 {
                continue;
            }
            let t_hit = if t_enter >= 0.0 { t_enter } else { 0.0 };
            if t_hit < best_t {
                best_t = t_hit;
                best_idx = i as i32;
            }
        }
        RAY_OUT[0] = best_t;
    }

    best_idx
}

#[no_mangle]
pub extern "C" fn step_enemies_batch(
    count: usize,
    dt: f32,
    arena_half_size: f32,
    step_height: f32,
    gravity: f32,
) {
    let n = if count > MAX_ENEMIES { MAX_ENEMIES } else { count };

    unsafe {
        let n_boxes = BOX_COUNT;
        let n_ramps = RAMP_COUNT;

        for e in 0..n {
            let base = e * ENEMY_STEP_STRIDE;
            let mut px = ENEMY_STEP_BUF[base];
            let prev_y = ENEMY_STEP_BUF[base + 1];
            let mut pz = ENEMY_STEP_BUF[base + 2];
            let mut vx = ENEMY_STEP_BUF[base + 3];
            let mut vy = ENEMY_STEP_BUF[base + 4];
            let mut vz = ENEMY_STEP_BUF[base + 5];
            let r = ENEMY_STEP_BUF[base + 6];
            let h = ENEMY_STEP_BUF[base + 7];
            let was_grounded = ENEMY_STEP_BUF[base + 8] > 0.5;
            let mut hit_wall = false;

            vy -= gravity * dt;

            px += vx * dt;
            for i in 0..n_boxes {
                let o = i * BOX_STRIDE;
                let min_x = BOX_BUF[o];
                let max_x = BOX_BUF[o + 1];
                let min_y = BOX_BUF[o + 2];
                let max_y = BOX_BUF[o + 3];
                let min_z = BOX_BUF[o + 4];
                let max_z = BOX_BUF[o + 5];
                if prev_y + h <= min_y + 1.0 || max_y <= prev_y + step_height {
                    continue;
                }
                if pz + r <= min_z || pz - r >= max_z {
                    continue;
                }
                if px + r > min_x && px - r < max_x {
                    if vx > 0.0 {
                        px = min_x - r;
                    } else if vx < 0.0 {
                        px = max_x + r;
                    } else {
                        let pen_left = px + r - min_x;
                        let pen_right = max_x - (px - r);
                        px = if pen_left < pen_right { min_x - r } else { max_x + r };
                    }
                    vx = 0.0;
                    hit_wall = true;
                }
            }
            for i in 0..n_ramps {
                let o = i * RAMP_STRIDE;
                let min_x = RAMP_BUF[o];
                let max_x = RAMP_BUF[o + 1];
                let min_z = RAMP_BUF[o + 2];
                let max_z = RAMP_BUF[o + 3];
                let high_y = RAMP_BUF[o + 6];
                if pz + r <= min_z || pz - r >= max_z {
                    continue;
                }
                if px + r > min_x && px - r < max_x {
                    let cx = clamp_f32(px, min_x, max_x);
                    let cz = clamp_f32(pz, min_z, max_z);
                    let ry = ramp_surface_y(o, cx, cz);
                    if ry > prev_y + step_height + 4.0 && prev_y < high_y {
                        if vx > 0.0 {
                            px = min_x - r;
                        } else if vx < 0.0 {
                            px = max_x + r;
                        }
                        vx = 0.0;
                        hit_wall = true;
                    }
                }
            }

            pz += vz * dt;
            for i in 0..n_boxes {
                let o = i * BOX_STRIDE;
                let min_x = BOX_BUF[o];
                let max_x = BOX_BUF[o + 1];
                let min_y = BOX_BUF[o + 2];
                let max_y = BOX_BUF[o + 3];
                let min_z = BOX_BUF[o + 4];
                let max_z = BOX_BUF[o + 5];
                if prev_y + h <= min_y + 1.0 || max_y <= prev_y + step_height {
                    continue;
                }
                if px + r <= min_x || px - r >= max_x {
                    continue;
                }
                if pz + r > min_z && pz - r < max_z {
                    if vz > 0.0 {
                        pz = min_z - r;
                    } else if vz < 0.0 {
                        pz = max_z + r;
                    } else {
                        let pen_back = pz + r - min_z;
                        let pen_front = max_z - (pz - r);
                        pz = if pen_back < pen_front { min_z - r } else { max_z + r };
                    }
                    vz = 0.0;
                    hit_wall = true;
                }
            }
            for i in 0..n_ramps {
                let o = i * RAMP_STRIDE;
                let min_x = RAMP_BUF[o];
                let max_x = RAMP_BUF[o + 1];
                let min_z = RAMP_BUF[o + 2];
                let max_z = RAMP_BUF[o + 3];
                let high_y = RAMP_BUF[o + 6];
                if px + r <= min_x || px - r >= max_x {
                    continue;
                }
                if pz + r > min_z && pz - r < max_z {
                    let cx = clamp_f32(px, min_x, max_x);
                    let cz = clamp_f32(pz, min_z, max_z);
                    let ry = ramp_surface_y(o, cx, cz);
                    if ry > prev_y + step_height + 4.0 && prev_y < high_y {
                        if vz > 0.0 {
                            pz = min_z - r;
                        } else if vz < 0.0 {
                            pz = max_z + r;
                        }
                        vz = 0.0;
                        hit_wall = true;
                    }
                }
            }

            let max_coord = arena_half_size - r - 8.0;
            if px > max_coord {
                px = max_coord;
                vx = 0.0;
                hit_wall = true;
            } else if px < -max_coord {
                px = -max_coord;
                vx = 0.0;
                hit_wall = true;
            }
            if pz > max_coord {
                pz = max_coord;
                vz = 0.0;
                hit_wall = true;
            } else if pz < -max_coord {
                pz = -max_coord;
                vz = 0.0;
                hit_wall = true;
            }

            let mut new_y = prev_y + vy * dt;
            let mut support_y = 0.0f32;
            let mut found_support = new_y <= 0.0;

            for i in 0..n_boxes {
                let o = i * BOX_STRIDE;
                let min_x = BOX_BUF[o];
                let max_x = BOX_BUF[o + 1];
                let min_y = BOX_BUF[o + 2];
                let max_y = BOX_BUF[o + 3];
                let min_z = BOX_BUF[o + 4];
                let max_z = BOX_BUF[o + 5];
                if px + r <= min_x + 1.0
                    || px - r >= max_x - 1.0
                    || pz + r <= min_z + 1.0
                    || pz - r >= max_z - 1.0
                {
                    continue;
                }
                let snap = if was_grounded && vy <= 0.0 { 4.0 } else { 0.0 };
                if max_y <= prev_y + step_height + 2.0 && new_y <= max_y + snap {
                    if max_y >= support_y {
                        support_y = max_y;
                        found_support = true;
                    }
                } else if vy > 0.0 && prev_y + h <= min_y + 4.0 && new_y + h > min_y {
                    new_y = min_y - h;
                    vy = 0.0;
                }
            }

            let rr = r * 0.75;
            for i in 0..n_ramps {
                let o = i * RAMP_STRIDE;
                let min_x = RAMP_BUF[o];
                let max_x = RAMP_BUF[o + 1];
                let min_z = RAMP_BUF[o + 2];
                let max_z = RAMP_BUF[o + 3];
                if px + rr <= min_x || px - rr >= max_x || pz + rr <= min_z || pz - rr >= max_z {
                    continue;
                }
                let sx = clamp_f32(px, min_x, max_x);
                let sz = clamp_f32(pz, min_z, max_z);
                let ry = ramp_surface_y(o, sx, sz);
                let snap_down = if was_grounded && vy <= 0.0 { 14.0 } else { 2.0 };
                if prev_y >= ry - step_height - 4.0 && new_y <= ry + snap_down {
                    if ry >= support_y {
                        support_y = ry;
                        found_support = true;
                    }
                }
            }

            let final_y: f32;
            let grounded: bool;
            if found_support && vy <= 0.0 {
                final_y = support_y;
                vy = 0.0;
                grounded = true;
            } else if new_y <= 0.0 {
                final_y = 0.0;
                vy = 0.0;
                grounded = true;
            } else {
                final_y = new_y;
                grounded = false;
            }

            ENEMY_STEP_BUF[base] = px;
            ENEMY_STEP_BUF[base + 1] = final_y;
            ENEMY_STEP_BUF[base + 2] = pz;
            ENEMY_STEP_BUF[base + 3] = vx;
            ENEMY_STEP_BUF[base + 4] = vy;
            ENEMY_STEP_BUF[base + 5] = vz;
            ENEMY_STEP_BUF[base + 8] = if grounded { 1.0 } else { 0.0 };
            ENEMY_STEP_BUF[base + 9] = if hit_wall { 1.0 } else { 0.0 };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn raycast_box_and_ramp() {
        unsafe {
            BOX_BUF[0] = 50.0;
            BOX_BUF[1] = 100.0;
            BOX_BUF[2] = 0.0;
            BOX_BUF[3] = 80.0;
            BOX_BUF[4] = -20.0;
            BOX_BUF[5] = 20.0;
            set_box_count(1);

            RAMP_BUF[0] = -100.0;
            RAMP_BUF[1] = -20.0;
            RAMP_BUF[2] = -20.0;
            RAMP_BUF[3] = 20.0;
            RAMP_BUF[4] = 0.0;
            RAMP_BUF[5] = 0.0;
            RAMP_BUF[6] = 40.0;
            RAMP_BUF[7] = 0.0;
            finalize_ramps(1);

            let hit = raycast_world(0.0, 20.0, 0.0, 1.0, 0.0, 0.0, 500.0, 0);
            assert_eq!(hit, 1);
            assert!((RAY_OUT[0] - 50.0).abs() < 1e-4);
            assert!((RAY_OUT[1] - (-1.0)).abs() < 1e-4);

            let ramp_hit = raycast_world(-60.0, 100.0, 0.0, 0.0, -1.0, 0.0, 500.0, 1);
            assert_eq!(ramp_hit, 1);
            assert!((RAY_OUT[0] - 80.0).abs() < 1e-3);
            assert!(RAY_OUT[2] > 0.8);
        }
    }

    #[test]
    fn raycast_enemy_cylinder_closest() {
        unsafe {
            ENEMY_CYL_BUF[0] = 100.0;
            ENEMY_CYL_BUF[1] = 0.0;
            ENEMY_CYL_BUF[2] = 0.0;
            ENEMY_CYL_BUF[3] = 20.0;
            ENEMY_CYL_BUF[4] = 75.0;

            ENEMY_CYL_BUF[5] = 200.0;
            ENEMY_CYL_BUF[6] = 0.0;
            ENEMY_CYL_BUF[7] = 0.0;
            ENEMY_CYL_BUF[8] = 20.0;
            ENEMY_CYL_BUF[9] = 75.0;

            let idx = raycast_enemies(0.0, 40.0, 0.0, 1.0, 0.0, 0.0, 500.0, 2);
            assert_eq!(idx, 0);
            assert!((RAY_OUT[0] - 80.0).abs() < 1e-4);
        }
    }

    #[test]
    fn step_enemy_climbs_ramp_and_stops_at_wall() {
        unsafe {
            BOX_BUF[0] = 120.0;
            BOX_BUF[1] = 160.0;
            BOX_BUF[2] = 0.0;
            BOX_BUF[3] = 100.0;
            BOX_BUF[4] = -50.0;
            BOX_BUF[5] = 50.0;
            set_box_count(1);

            RAMP_BUF[0] = 0.0;
            RAMP_BUF[1] = 100.0;
            RAMP_BUF[2] = -40.0;
            RAMP_BUF[3] = 40.0;
            RAMP_BUF[4] = 0.0;
            RAMP_BUF[5] = 0.0;
            RAMP_BUF[6] = 50.0;
            RAMP_BUF[7] = 0.0;
            finalize_ramps(1);

            ENEMY_STEP_BUF[0] = 40.0;
            ENEMY_STEP_BUF[1] = 20.0;
            ENEMY_STEP_BUF[2] = 0.0;
            ENEMY_STEP_BUF[3] = 200.0;
            ENEMY_STEP_BUF[4] = 0.0;
            ENEMY_STEP_BUF[5] = 0.0;
            ENEMY_STEP_BUF[6] = 20.0;
            ENEMY_STEP_BUF[7] = 76.0;
            ENEMY_STEP_BUF[8] = 1.0;
            ENEMY_STEP_BUF[9] = 0.0;

            step_enemies_batch(1, 0.05, 900.0, 18.0, 800.0);
            assert!((ENEMY_STEP_BUF[0] - 50.0).abs() < 1e-3);
            assert!((ENEMY_STEP_BUF[1] - 25.0).abs() < 1e-3);
            assert_eq!(ENEMY_STEP_BUF[8], 1.0);
            assert_eq!(ENEMY_STEP_BUF[9], 0.0);
        }
    }
}
