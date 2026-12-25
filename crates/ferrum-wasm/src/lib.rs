//! Zero-overhead C-ABI WebAssembly export layer for Ferrum 1.0.
//! Compiles directly to `wasm32-unknown-unknown` with zero `wasm-bindgen` glue overhead.

use std::alloc::{alloc, dealloc, Layout};

use ferrum_core::gltf::{parse_glb, ParsedGlb};
use ferrum_core::handle::EntityId;
use ferrum_core::kernels::{step_orbital_swarm, step_wave_grid};
use ferrum_core::math::{Ray, Vec3};
use ferrum_core::raycast::raycast_nearest;
use ferrum_core::world::World;

const ALIGN: usize = 16;

// ============================================================================
// Linear Memory Allocator
// ============================================================================

#[no_mangle]
pub extern "C" fn ferrum_alloc(len: usize) -> *mut u8 {
    let size = len.max(1);
    let Ok(layout) = Layout::from_size_align(size, ALIGN) else {
        return core::ptr::null_mut();
    };
    unsafe { alloc(layout) }
}

#[no_mangle]
pub extern "C" fn ferrum_dealloc(ptr: *mut u8, len: usize) {
    if ptr.is_null() {
        return;
    }
    let size = len.max(1);
    if let Ok(layout) = Layout::from_size_align(size, ALIGN) {
        unsafe { dealloc(ptr, layout) };
    }
}

// ============================================================================
// World Lifecycle & Entity Operations
// ============================================================================

#[no_mangle]
pub extern "C" fn world_create(initial_capacity: u32) -> *mut World {
    Box::into_raw(Box::new(World::new(initial_capacity as usize)))
}

#[no_mangle]
pub extern "C" fn world_destroy(ptr: *mut World) {
    if !ptr.is_null() {
        unsafe { drop(Box::from_raw(ptr)) };
    }
}

#[no_mangle]
pub extern "C" fn world_spawn(ptr: *mut World, batch_id: u32, material_id: u32, local_radius: f32) -> u32 {
    if ptr.is_null() { return EntityId::NONE.0; }
    unsafe { (&mut *ptr).spawn(batch_id, material_id, local_radius).0 }
}

#[no_mangle]
pub extern "C" fn world_spawn_batch(
    ptr: *mut World,
    count: u32,
    batch_id: u32,
    material_id: u32,
    local_radius: f32,
    out_ids_ptr: *mut u32,
) -> u32 {
    if ptr.is_null() || out_ids_ptr.is_null() || count == 0 {
        return 0;
    }
    unsafe {
        let world = &mut *ptr;
        let out = core::slice::from_raw_parts_mut(out_ids_ptr, count as usize);
        world.spawn_batch_into(count, batch_id, material_id, local_radius, out)
    }
}

#[no_mangle]
pub extern "C" fn world_despawn(ptr: *mut World, entity_id: u32) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { u32::from((&mut *ptr).despawn(EntityId(entity_id))) }
}

#[no_mangle]
pub extern "C" fn world_is_alive(ptr: *const World, entity_id: u32) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { u32::from((&*ptr).is_alive(EntityId(entity_id))) }
}

#[no_mangle]
pub extern "C" fn world_set_position(ptr: *mut World, entity_id: u32, x: f32, y: f32, z: f32) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { u32::from((&mut *ptr).set_position(EntityId(entity_id), x, y, z)) }
}

#[no_mangle]
pub extern "C" fn world_set_rotation(ptr: *mut World, entity_id: u32, x: f32, y: f32, z: f32, w: f32) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { u32::from((&mut *ptr).set_rotation(EntityId(entity_id), x, y, z, w)) }
}

#[no_mangle]
pub extern "C" fn world_rotate_euler_delta(
    ptr: *mut World,
    entity_id: u32,
    dyaw: f32,
    dpitch: f32,
    droll: f32,
) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { u32::from((&mut *ptr).rotate_euler_delta(EntityId(entity_id), dyaw, dpitch, droll)) }
}

#[no_mangle]
pub extern "C" fn world_set_scale(ptr: *mut World, entity_id: u32, x: f32, y: f32, z: f32) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { u32::from((&mut *ptr).set_scale(EntityId(entity_id), x, y, z)) }
}

#[no_mangle]
pub extern "C" fn world_set_local_bounds(
    ptr: *mut World,
    entity_id: u32,
    cx: f32,
    cy: f32,
    cz: f32,
    radius: f32,
) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { u32::from((&mut *ptr).set_local_bounds(EntityId(entity_id), cx, cy, cz, radius)) }
}

#[no_mangle]
pub extern "C" fn world_set_material(ptr: *mut World, entity_id: u32, material_id: u32) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { u32::from((&mut *ptr).set_material(EntityId(entity_id), material_id)) }
}

#[no_mangle]
pub extern "C" fn world_set_batch(ptr: *mut World, entity_id: u32, batch_id: u32) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { u32::from((&mut *ptr).set_batch(EntityId(entity_id), batch_id)) }
}

#[no_mangle]
pub extern "C" fn world_set_visible(ptr: *mut World, entity_id: u32, visible: u32) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { u32::from((&mut *ptr).set_visible(EntityId(entity_id), visible != 0)) }
}

#[no_mangle]
pub extern "C" fn world_set_cast_shadow(ptr: *mut World, entity_id: u32, cast: u32) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { u32::from((&mut *ptr).set_cast_shadow(EntityId(entity_id), cast != 0)) }
}

#[no_mangle]
pub extern "C" fn world_set_parent(ptr: *mut World, child_id: u32, parent_id: u32) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { u32::from((&mut *ptr).set_parent(EntityId(child_id), EntityId(parent_id))) }
}

#[no_mangle]
pub extern "C" fn world_mark_slot_dirty(ptr: *mut World, slot: u32) {
    if !ptr.is_null() {
        unsafe { (&mut *ptr).mark_slot_dirty(slot) };
    }
}

#[no_mangle]
pub extern "C" fn world_mark_all_dirty(ptr: *mut World) {
    if !ptr.is_null() {
        unsafe { (&mut *ptr).mark_all_dirty() };
    }
}

#[no_mangle]
pub extern "C" fn world_clear_dirty_chunks(ptr: *mut World) {
    if !ptr.is_null() {
        unsafe { (&mut *ptr).clear_dirty_chunks() };
    }
}

#[no_mangle]
pub extern "C" fn world_step(ptr: *mut World) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { (&mut *ptr).step().dirty_chunk_count }
}

#[no_mangle]
pub extern "C" fn world_step_orbital_swarm(ptr: *mut World, start_slot: u32, count: u32, time: f32, dt: f32) {
    if !ptr.is_null() {
        unsafe { step_orbital_swarm(&mut *ptr, start_slot, count, time, dt) };
    }
}

#[no_mangle]
pub extern "C" fn world_step_wave_grid(ptr: *mut World, start_slot: u32, count: u32, time: f32) {
    if !ptr.is_null() {
        unsafe { step_wave_grid(&mut *ptr, start_slot, count, time) };
    }
}

// ============================================================================
// Zero-Copy Memory Pointers & Telemetry
// ============================================================================

#[no_mangle]
pub extern "C" fn world_active_count(ptr: *const World) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { (&*ptr).active_count }
}

#[no_mangle]
pub extern "C" fn world_max_slot(ptr: *const World) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { (&*ptr).max_slot }
}

#[no_mangle]
pub extern "C" fn world_capacity(ptr: *const World) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { (&*ptr).capacity as u32 }
}

#[no_mangle]
pub extern "C" fn world_dirty_chunk_count(ptr: *const World) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { (&*ptr).dirty_chunk_count }
}

#[no_mangle]
pub extern "C" fn world_meta_dirty(ptr: *const World) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { (&*ptr).meta_dirty as u32 }
}

#[no_mangle]
pub extern "C" fn world_clear_meta_dirty(ptr: *mut World) {
    if !ptr.is_null() {
        unsafe { (&mut *ptr).meta_dirty = 0 };
    }
}

#[no_mangle]
pub extern "C" fn world_dirty_chunks_len(ptr: *const World) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { (&*ptr).dirty_chunks.len() as u32 }
}

#[no_mangle]
pub extern "C" fn world_dirty_chunks_ptr(ptr: *const World) -> *const u32 {
    if ptr.is_null() { return core::ptr::null(); }
    unsafe { (&*ptr).dirty_chunks.as_ptr() }
}

#[no_mangle]
pub extern "C" fn world_positions_ptr(ptr: *mut World) -> *mut f32 {
    if ptr.is_null() { return core::ptr::null_mut(); }
    unsafe { (&mut *ptr).positions.as_mut_ptr() }
}

#[no_mangle]
pub extern "C" fn world_rotations_ptr(ptr: *mut World) -> *mut f32 {
    if ptr.is_null() { return core::ptr::null_mut(); }
    unsafe { (&mut *ptr).rotations.as_mut_ptr() }
}

#[no_mangle]
pub extern "C" fn world_scales_ptr(ptr: *mut World) -> *mut f32 {
    if ptr.is_null() { return core::ptr::null_mut(); }
    unsafe { (&mut *ptr).scales.as_mut_ptr() }
}

#[no_mangle]
pub extern "C" fn world_matrices_ptr(ptr: *const World) -> *const f32 {
    if ptr.is_null() { return core::ptr::null(); }
    unsafe { (&*ptr).world_matrices.as_ptr() }
}

#[no_mangle]
pub extern "C" fn world_bounds_ptr(ptr: *const World) -> *const f32 {
    if ptr.is_null() { return core::ptr::null(); }
    unsafe { (&*ptr).world_bounds.as_ptr() }
}

#[no_mangle]
pub extern "C" fn world_meta_ptr(ptr: *const World) -> *const u32 {
    if ptr.is_null() { return core::ptr::null(); }
    unsafe { (&*ptr).instance_meta.as_ptr() }
}

#[no_mangle]
pub extern "C" fn world_batch_counts_len(ptr: *const World) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { (&*ptr).batch_counts.len() as u32 }
}

#[no_mangle]
pub extern "C" fn world_batch_counts_ptr(ptr: *const World) -> *const u32 {
    if ptr.is_null() { return core::ptr::null(); }
    unsafe { (&*ptr).batch_counts.as_ptr() }
}

// ============================================================================
// Spatial Raycasting
// ============================================================================

/// Returns hit `EntityId` (or `u32::MAX` on miss). When hit, writes `[distance, hx, hy, hz]` into `out_f32_ptr`.
#[no_mangle]
pub extern "C" fn world_raycast(
    ptr: *const World,
    ox: f32, oy: f32, oz: f32,
    dx: f32, dy: f32, dz: f32,
    out_f32_ptr: *mut f32,
) -> u32 {
    if ptr.is_null() {
        return EntityId::NONE.0;
    }
    let ray = Ray {
        origin: Vec3::new(ox, oy, oz),
        direction: Vec3::new(dx, dy, dz),
    };
    unsafe {
        if let Some(hit) = raycast_nearest(&*ptr, ray) {
            if !out_f32_ptr.is_null() {
                let out = core::slice::from_raw_parts_mut(out_f32_ptr, 4);
                out[0] = hit.distance;
                out[1] = hit.point.x;
                out[2] = hit.point.y;
                out[3] = hit.point.z;
            }
            hit.entity.0
        } else {
            EntityId::NONE.0
        }
    }
}

// ============================================================================
// Zero-Copy Binary GLB / glTF 2.0 Parser
// ============================================================================

#[no_mangle]
pub extern "C" fn glb_parse(data_ptr: *const u8, data_len: usize) -> *mut ParsedGlb {
    if data_ptr.is_null() || data_len == 0 {
        return core::ptr::null_mut();
    }
    let bytes = unsafe { core::slice::from_raw_parts(data_ptr, data_len) };
    match parse_glb(bytes) {
        Ok(parsed) => Box::into_raw(Box::new(parsed)),
        Err(_) => core::ptr::null_mut(),
    }
}

#[no_mangle]
pub extern "C" fn glb_free(ptr: *mut ParsedGlb) {
    if !ptr.is_null() {
        unsafe { drop(Box::from_raw(ptr)) };
    }
}

#[no_mangle]
pub extern "C" fn glb_primitive_count(ptr: *const ParsedGlb) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { (&*ptr).primitives.len() as u32 }
}

#[no_mangle]
pub extern "C" fn glb_primitive_vertices_ptr(ptr: *const ParsedGlb, idx: u32) -> *const f32 {
    if ptr.is_null() { return core::ptr::null(); }
    unsafe {
        (&*ptr).primitives.get(idx as usize).map_or(core::ptr::null(), |p| p.vertices.as_ptr())
    }
}

#[no_mangle]
pub extern "C" fn glb_primitive_vertices_len(ptr: *const ParsedGlb, idx: u32) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe {
        (&*ptr).primitives.get(idx as usize).map_or(0, |p| p.vertices.len() as u32)
    }
}

#[no_mangle]
pub extern "C" fn glb_primitive_indices_ptr(ptr: *const ParsedGlb, idx: u32) -> *const u32 {
    if ptr.is_null() { return core::ptr::null(); }
    unsafe {
        (&*ptr).primitives.get(idx as usize).map_or(core::ptr::null(), |p| p.indices.as_ptr())
    }
}

#[no_mangle]
pub extern "C" fn glb_primitive_indices_len(ptr: *const ParsedGlb, idx: u32) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe {
        (&*ptr).primitives.get(idx as usize).map_or(0, |p| p.indices.len() as u32)
    }
}

#[no_mangle]
pub extern "C" fn glb_primitive_bounds_ptr(ptr: *const ParsedGlb, idx: u32) -> *const f32 {
    if ptr.is_null() { return core::ptr::null(); }
    unsafe {
        (&*ptr).primitives.get(idx as usize).map_or(core::ptr::null(), |p| p.bounds.as_ptr())
    }
}

#[no_mangle]
pub extern "C" fn glb_primitive_material_index(ptr: *const ParsedGlb, idx: u32) -> i32 {
    if ptr.is_null() { return -1; }
    unsafe {
        (&*ptr).primitives.get(idx as usize).map_or(-1, |p| p.material_index)
    }
}

#[no_mangle]
pub extern "C" fn glb_material_count(ptr: *const ParsedGlb) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { (&*ptr).materials.len() as u32 }
}

#[no_mangle]
pub extern "C" fn glb_material_copy_f32(ptr: *const ParsedGlb, idx: u32, out_ptr: *mut f32) {
    if ptr.is_null() || out_ptr.is_null() { return; }
    unsafe {
        if let Some(m) = (&*ptr).materials.get(idx as usize) {
            let out = core::slice::from_raw_parts_mut(out_ptr, 9);
            out[0] = m.base_color[0];
            out[1] = m.base_color[1];
            out[2] = m.base_color[2];
            out[3] = m.base_color[3];
            out[4] = m.metallic;
            out[5] = m.roughness;
            out[6] = m.emissive[0];
            out[7] = m.emissive[1];
            out[8] = m.emissive[2];
        }
    }
}

#[no_mangle]
pub extern "C" fn glb_material_copy_images(ptr: *const ParsedGlb, idx: u32, out_ptr: *mut i32) {
    if ptr.is_null() || out_ptr.is_null() { return; }
    unsafe {
        if let Some(m) = (&*ptr).materials.get(idx as usize) {
            let out = core::slice::from_raw_parts_mut(out_ptr, 3);
            out[0] = m.base_color_image;
            out[1] = m.normal_image;
            out[2] = m.metallic_roughness_image;
        }
    }
}

#[no_mangle]
pub extern "C" fn glb_image_count(ptr: *const ParsedGlb) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { (&*ptr).images.len() as u32 }
}

#[no_mangle]
pub extern "C" fn glb_image_data_ptr(ptr: *const ParsedGlb, idx: u32) -> *const u8 {
    if ptr.is_null() { return core::ptr::null(); }
    unsafe {
        (&*ptr).images.get(idx as usize).map_or(core::ptr::null(), |im| im.data.as_ptr())
    }
}

#[no_mangle]
pub extern "C" fn glb_image_data_len(ptr: *const ParsedGlb, idx: u32) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe {
        (&*ptr).images.get(idx as usize).map_or(0, |im| im.data.len() as u32)
    }
}

#[no_mangle]
pub extern "C" fn glb_image_mime_ptr(ptr: *const ParsedGlb, idx: u32) -> *const u8 {
    if ptr.is_null() { return core::ptr::null(); }
    unsafe {
        (&*ptr).images.get(idx as usize).map_or(core::ptr::null(), |im| im.mime_type.as_ptr())
    }
}

#[no_mangle]
pub extern "C" fn glb_image_mime_len(ptr: *const ParsedGlb, idx: u32) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe {
        (&*ptr).images.get(idx as usize).map_or(0, |im| im.mime_type.len() as u32)
    }
}

#[no_mangle]
pub extern "C" fn glb_node_count(ptr: *const ParsedGlb) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { (&*ptr).nodes.len() as u32 }
}

#[no_mangle]
pub extern "C" fn glb_node_copy_meta(
    ptr: *const ParsedGlb,
    idx: u32,
    out_i32_ptr: *mut i32,
    out_f32_ptr: *mut f32,
) {
    if ptr.is_null() || out_i32_ptr.is_null() || out_f32_ptr.is_null() { return; }
    unsafe {
        if let Some(n) = (&*ptr).nodes.get(idx as usize) {
            let oi = core::slice::from_raw_parts_mut(out_i32_ptr, 3);
            oi[0] = n.parent;
            oi[1] = n.primitive_start as i32;
            oi[2] = n.primitive_count as i32;

            let of = core::slice::from_raw_parts_mut(out_f32_ptr, 10);
            of[0] = n.translation[0];
            of[1] = n.translation[1];
            of[2] = n.translation[2];
            of[3] = n.rotation[0];
            of[4] = n.rotation[1];
            of[5] = n.rotation[2];
            of[6] = n.rotation[3];
            of[7] = n.scale[0];
            of[8] = n.scale[1];
            of[9] = n.scale[2];
        }
    }
}
