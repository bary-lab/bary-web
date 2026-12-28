//! Zero-overhead C-ABI WebAssembly export layer for Bary 2.3.
//! Compiles directly to `wasm32-unknown-unknown` with zero `wasm-bindgen` glue overhead.

#![allow(clippy::not_unsafe_ptr_arg_deref, clippy::too_many_arguments)]

use std::alloc::{alloc, dealloc, Layout};

use bary_core::animation::AnimationSystem;
use bary_core::gltf::{parse_glb, ParsedGlb};
use bary_core::handle::EntityId;
use bary_core::kernels::{step_orbital_swarm, step_wave_grid};
use bary_core::math::{Mat4, Ray, Vec3};
use bary_core::physics::PhysicsWorld;
use bary_core::raycast::raycast_nearest;
use bary_core::world::World;

const ALIGN: usize = 16;

// ============================================================================
// Linear Memory Allocator
// ============================================================================

#[no_mangle]
pub extern "C" fn bary_alloc(len: usize) -> *mut u8 {
    let size = len.max(1);
    let Ok(layout) = Layout::from_size_align(size, ALIGN) else {
        return core::ptr::null_mut();
    };
    unsafe { alloc(layout) }
}

#[no_mangle]
pub extern "C" fn bary_dealloc(ptr: *mut u8, len: usize) {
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
pub extern "C" fn world_is_negative_scale(ptr: *const World, entity_id: u32) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { u32::from((&*ptr).is_negative_scale(EntityId(entity_id))) }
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
pub extern "C" fn world_set_skin_offset(ptr: *mut World, entity_id: u32, skin_offset: u32) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { u32::from((&mut *ptr).set_skin_offset(EntityId(entity_id), skin_offset)) }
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

#[no_mangle]
pub extern "C" fn world_register_mesh_bvh(
    ptr: *mut World,
    mesh_id: u32,
    verts_ptr: *const f32,
    verts_len: u32,
    stride_floats: u32,
    indices_ptr: *const u32,
    indices_len: u32,
) -> u32 {
    if ptr.is_null() || verts_ptr.is_null() || indices_ptr.is_null() {
        return 0;
    }
    unsafe {
        let verts = core::slice::from_raw_parts(verts_ptr, verts_len as usize);
        let indices = core::slice::from_raw_parts(indices_ptr, indices_len as usize);
        if (&mut *ptr).register_mesh_bvh(mesh_id, verts, stride_floats as usize, indices) {
            1
        } else {
            0
        }
    }
}

#[no_mangle]
pub extern "C" fn world_set_mesh(ptr: *mut World, entity_id: u32, mesh_id: u32) -> u32 {
    if ptr.is_null() {
        return 0;
    }
    unsafe {
        if (&mut *ptr).set_entity_mesh(EntityId(entity_id), mesh_id) { 1 } else { 0 }
    }
}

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
                let out = core::slice::from_raw_parts_mut(out_f32_ptr, 8);
                out[0] = hit.distance;
                out[1] = hit.point.x;
                out[2] = hit.point.y;
                out[3] = hit.point.z;
                out[4] = hit.normal.x;
                out[5] = hit.normal.y;
                out[6] = hit.normal.z;
                out[7] = hit.triangle_index as f32;
            }
            hit.entity.0
        } else {
            EntityId::NONE.0
        }
    }
}

// ============================================================================
// Keyframe Animation & Skeletal Skinning System (Zero-GC in WASM)
// ============================================================================

#[no_mangle]
pub extern "C" fn anim_create() -> *mut AnimationSystem {
    Box::into_raw(Box::new(AnimationSystem::new()))
}

#[no_mangle]
pub extern "C" fn anim_destroy(ptr: *mut AnimationSystem) {
    if !ptr.is_null() {
        unsafe { drop(Box::from_raw(ptr)) };
    }
}

#[no_mangle]
pub extern "C" fn anim_add_instance(
    anim_ptr: *mut AnimationSystem,
    clip_id: u32,
    node_entities_ptr: *const u32,
    node_count: u32,
) -> u32 {
    if anim_ptr.is_null() || node_entities_ptr.is_null() {
        return u32::MAX;
    }
    unsafe {
        let slice = core::slice::from_raw_parts(node_entities_ptr, node_count as usize);
        let entities: Vec<EntityId> = slice.iter().map(|&id| EntityId(id)).collect();
        (&mut *anim_ptr).add_instance(clip_id, entities)
    }
}

#[no_mangle]
pub extern "C" fn anim_set_clip(anim_ptr: *mut AnimationSystem, inst_id: u32, clip_id: u32, reset_time: u32) {
    if !anim_ptr.is_null() {
        unsafe { (&mut *anim_ptr).set_instance_clip(inst_id, clip_id, reset_time != 0) };
    }
}

#[no_mangle]
pub extern "C" fn anim_cross_fade(
    anim_ptr: *mut AnimationSystem,
    inst_id: u32,
    clip_id: u32,
    duration: f32,
    reset_time: u32,
) {
    if !anim_ptr.is_null() {
        unsafe { (&mut *anim_ptr).cross_fade_instance(inst_id, clip_id, duration, reset_time != 0) };
    }
}

#[no_mangle]
pub extern "C" fn anim_set_time(anim_ptr: *mut AnimationSystem, inst_id: u32, time: f32) {
    if !anim_ptr.is_null() {
        unsafe { (&mut *anim_ptr).set_instance_time(inst_id, time) };
    }
}

#[no_mangle]
pub extern "C" fn anim_set_speed(anim_ptr: *mut AnimationSystem, inst_id: u32, speed: f32) {
    if !anim_ptr.is_null() {
        unsafe { (&mut *anim_ptr).set_instance_speed(inst_id, speed) };
    }
}

#[no_mangle]
pub extern "C" fn anim_set_playing(anim_ptr: *mut AnimationSystem, inst_id: u32, playing: u32) {
    if !anim_ptr.is_null() {
        unsafe { (&mut *anim_ptr).set_instance_playing(inst_id, playing != 0) };
    }
}

#[no_mangle]
pub extern "C" fn anim_remove_instance(anim_ptr: *mut AnimationSystem, inst_id: u32) {
    if !anim_ptr.is_null() {
        unsafe { (&mut *anim_ptr).remove_instance(inst_id) };
    }
}

#[no_mangle]
pub extern "C" fn anim_add_skin_instance(
    anim_ptr: *mut AnimationSystem,
    def_id: u32,
    mesh_entity: u32,
    joint_entities_ptr: *const u32,
    joint_count: u32,
    out_gpu_offset_ptr: *mut u32,
) -> u32 {
    if anim_ptr.is_null() || joint_entities_ptr.is_null() {
        return u32::MAX;
    }
    unsafe {
        let slice = core::slice::from_raw_parts(joint_entities_ptr, joint_count as usize);
        let joints: Vec<EntityId> = slice.iter().map(|&id| EntityId(id)).collect();
        let (id, gpu_offset) = (&mut *anim_ptr).add_skin_instance(def_id, EntityId(mesh_entity), joints);
        if !out_gpu_offset_ptr.is_null() {
            *out_gpu_offset_ptr = gpu_offset;
        }
        id
    }
}

#[no_mangle]
pub extern "C" fn anim_remove_skin_instance(anim_ptr: *mut AnimationSystem, skin_inst_id: u32) {
    if !anim_ptr.is_null() {
        unsafe { (&mut *anim_ptr).remove_skin_instance(skin_inst_id) };
    }
}

#[no_mangle]
pub extern "C" fn anim_step_animations(anim_ptr: *mut AnimationSystem, world_ptr: *mut World, dt: f32) {
    if !anim_ptr.is_null() && !world_ptr.is_null() {
        unsafe { (&mut *anim_ptr).step_animations(&mut *world_ptr, dt) };
    }
}

#[no_mangle]
pub extern "C" fn anim_step_skins(anim_ptr: *mut AnimationSystem, world_ptr: *const World) {
    if !anim_ptr.is_null() && !world_ptr.is_null() {
        unsafe { (&mut *anim_ptr).step_skins(&*world_ptr) };
    }
}

#[no_mangle]
pub extern "C" fn anim_joint_matrices_ptr(anim_ptr: *const AnimationSystem) -> *const f32 {
    if anim_ptr.is_null() { return core::ptr::null(); }
    unsafe { (&*anim_ptr).joint_matrices.as_ptr() }
}

#[no_mangle]
pub extern "C" fn anim_total_joints(anim_ptr: *const AnimationSystem) -> u32 {
    if anim_ptr.is_null() { return 0; }
    unsafe { (&*anim_ptr).total_joints }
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

/// Transfers all parsed AnimationClips directly from ParsedGlb into AnimationSystem inside WASM (zero JS copies).
#[no_mangle]
pub extern "C" fn glb_register_animations(
    glb_ptr: *mut ParsedGlb,
    anim_ptr: *mut AnimationSystem,
    out_clip_ids_ptr: *mut u32,
) -> u32 {
    if glb_ptr.is_null() || anim_ptr.is_null() {
        return 0;
    }
    unsafe {
        let glb = &*glb_ptr;
        let anim = &mut *anim_ptr;
        let count = glb.animations.len();
        if !out_clip_ids_ptr.is_null() && count > 0 {
            let out = core::slice::from_raw_parts_mut(out_clip_ids_ptr, count);
            for (i, clip) in glb.animations.iter().enumerate() {
                out[i] = anim.add_clip(clip.clone());
            }
        }
        count as u32
    }
}

/// Transfers all parsed SkinDefs (`inverseBindMatrices`) directly into AnimationSystem inside WASM.
#[no_mangle]
pub extern "C" fn glb_register_skins(
    glb_ptr: *const ParsedGlb,
    anim_ptr: *mut AnimationSystem,
    out_def_ids_ptr: *mut u32,
) -> u32 {
    if glb_ptr.is_null() || anim_ptr.is_null() {
        return 0;
    }
    unsafe {
        let glb = &*glb_ptr;
        let anim = &mut *anim_ptr;
        let count = glb.skins.len();
        if !out_def_ids_ptr.is_null() && count > 0 {
            let out = core::slice::from_raw_parts_mut(out_def_ids_ptr, count);
            for (i, sk) in glb.skins.iter().enumerate() {
                let mut ibms = Vec::with_capacity(sk.joints.len());
                for chunk in sk.inverse_bind_matrices.as_chunks::<16>().0 {
                    ibms.push(Mat4(*chunk));
                }
                out[i] = anim.add_skin_def(ibms);
            }
        }
        count as u32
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
    unsafe { (&*ptr).primitives.get(idx as usize).map_or(core::ptr::null(), |p| p.vertices.as_ptr()) }
}

#[no_mangle]
pub extern "C" fn glb_primitive_vertices_len(ptr: *const ParsedGlb, idx: u32) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { (&*ptr).primitives.get(idx as usize).map_or(0, |p| p.vertices.len() as u32) }
}

#[no_mangle]
pub extern "C" fn glb_primitive_indices_ptr(ptr: *const ParsedGlb, idx: u32) -> *const u32 {
    if ptr.is_null() { return core::ptr::null(); }
    unsafe { (&*ptr).primitives.get(idx as usize).map_or(core::ptr::null(), |p| p.indices.as_ptr()) }
}

#[no_mangle]
pub extern "C" fn glb_primitive_indices_len(ptr: *const ParsedGlb, idx: u32) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { (&*ptr).primitives.get(idx as usize).map_or(0, |p| p.indices.len() as u32) }
}

#[no_mangle]
pub extern "C" fn glb_primitive_skin_joints_ptr(ptr: *const ParsedGlb, idx: u32) -> *const u16 {
    if ptr.is_null() { return core::ptr::null(); }
    unsafe { (&*ptr).primitives.get(idx as usize).map_or(core::ptr::null(), |p| p.skin_joints.as_ptr()) }
}

#[no_mangle]
pub extern "C" fn glb_primitive_skin_joints_len(ptr: *const ParsedGlb, idx: u32) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { (&*ptr).primitives.get(idx as usize).map_or(0, |p| p.skin_joints.len() as u32) }
}

#[no_mangle]
pub extern "C" fn glb_primitive_skin_weights_ptr(ptr: *const ParsedGlb, idx: u32) -> *const f32 {
    if ptr.is_null() { return core::ptr::null(); }
    unsafe { (&*ptr).primitives.get(idx as usize).map_or(core::ptr::null(), |p| p.skin_weights.as_ptr()) }
}

#[no_mangle]
pub extern "C" fn glb_primitive_skin_weights_len(ptr: *const ParsedGlb, idx: u32) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { (&*ptr).primitives.get(idx as usize).map_or(0, |p| p.skin_weights.len() as u32) }
}

#[no_mangle]
pub extern "C" fn glb_primitive_is_draco(ptr: *const ParsedGlb, idx: u32) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { (&*ptr).primitives.get(idx as usize).map_or(0, |p| u32::from(p.draco.is_some())) }
}

#[no_mangle]
pub extern "C" fn glb_primitive_draco_data_ptr(ptr: *const ParsedGlb, idx: u32) -> *const u8 {
    if ptr.is_null() { return core::ptr::null(); }
    unsafe {
        (&*ptr)
            .primitives
            .get(idx as usize)
            .and_then(|p| p.draco.as_ref())
            .map_or(core::ptr::null(), |d| d.compressed_bytes.as_ptr())
    }
}

#[no_mangle]
pub extern "C" fn glb_primitive_draco_data_len(ptr: *const ParsedGlb, idx: u32) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe {
        (&*ptr)
            .primitives
            .get(idx as usize)
            .and_then(|p| p.draco.as_ref())
            .map_or(0, |d| d.compressed_bytes.len() as u32)
    }
}

#[no_mangle]
pub extern "C" fn glb_primitive_draco_copy_attrs(ptr: *const ParsedGlb, idx: u32, out_i32_ptr: *mut i32) {
    if ptr.is_null() || out_i32_ptr.is_null() { return; }
    unsafe {
        if let Some(d) = (&*ptr).primitives.get(idx as usize).and_then(|p| p.draco.as_ref()) {
            let out = core::slice::from_raw_parts_mut(out_i32_ptr, 7);
            out[0] = d.attr_position;
            out[1] = d.attr_normal;
            out[2] = d.attr_uv0;
            out[3] = d.attr_uv1;
            out[4] = d.attr_tangent;
            out[5] = d.attr_joints;
            out[6] = d.attr_weights;
        }
    }
}

#[no_mangle]
pub extern "C" fn glb_primitive_bounds_ptr(ptr: *const ParsedGlb, idx: u32) -> *const f32 {
    if ptr.is_null() { return core::ptr::null(); }
    unsafe { (&*ptr).primitives.get(idx as usize).map_or(core::ptr::null(), |p| p.bounds.as_ptr()) }
}

#[no_mangle]
pub extern "C" fn glb_primitive_copy_aabb(ptr: *const ParsedGlb, idx: u32, out_f32_ptr: *mut f32) {
    if ptr.is_null() || out_f32_ptr.is_null() { return; }
    unsafe {
        if let Some(p) = (&*ptr).primitives.get(idx as usize) {
            let out = core::slice::from_raw_parts_mut(out_f32_ptr, 6);
            out[0] = p.aabb_min[0];
            out[1] = p.aabb_min[1];
            out[2] = p.aabb_min[2];
            out[3] = p.aabb_max[0];
            out[4] = p.aabb_max[1];
            out[5] = p.aabb_max[2];
        }
    }
}

#[no_mangle]
pub extern "C" fn glb_primitive_colors_ptr(ptr: *const ParsedGlb, idx: u32) -> *const f32 {
    if ptr.is_null() { return core::ptr::null(); }
    unsafe { (&*ptr).primitives.get(idx as usize).map_or(core::ptr::null(), |p| p.colors.as_ptr()) }
}

#[no_mangle]
pub extern "C" fn glb_primitive_colors_len(ptr: *const ParsedGlb, idx: u32) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { (&*ptr).primitives.get(idx as usize).map_or(0, |p| p.colors.len() as u32) }
}

#[no_mangle]
pub extern "C" fn glb_primitive_material_index(ptr: *const ParsedGlb, idx: u32) -> i32 {
    if ptr.is_null() { return -1; }
    unsafe { (&*ptr).primitives.get(idx as usize).map_or(-1, |p| p.material_index) }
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
            let out = core::slice::from_raw_parts_mut(out_ptr, 36);
            out[0] = m.base_color[0];
            out[1] = m.base_color[1];
            out[2] = m.base_color[2];
            out[3] = m.base_color[3];
            out[4] = m.metallic;
            out[5] = m.roughness;
            out[6] = m.emissive[0];
            out[7] = m.emissive[1];
            out[8] = m.emissive[2];
            out[9] = m.alpha_cutoff;
            out[10] = m.occlusion_strength;
            out[11] = if m.double_sided { 1.0 } else { 0.0 };
            out[12] = m.emissive_strength;
            out[13] = m.ior;
            out[14] = m.clearcoat;
            out[15] = m.clearcoat_roughness;
            out[16] = m.sheen_color[0];
            out[17] = m.sheen_color[1];
            out[18] = m.sheen_color[2];
            out[19] = m.sheen_roughness;
            out[20] = m.specular_color[0];
            out[21] = m.specular_color[1];
            out[22] = m.specular_color[2];
            out[23] = m.specular_factor;
            out[24] = m.iridescence;
            out[25] = m.iridescence_ior;
            out[26] = m.iridescence_thickness;
            out[27] = m.anisotropy;
            out[28] = m.anisotropy_rotation;
            out[29] = m.transmission;
            out[30] = m.thickness_factor;
            out[31] = m.attenuation_distance;
            out[32] = m.attenuation_color[0];
            out[33] = m.attenuation_color[1];
            out[34] = m.attenuation_color[2];
            out[35] = m.dispersion;
        }
    }
}

#[no_mangle]
pub extern "C" fn glb_material_copy_i32(ptr: *const ParsedGlb, idx: u32, out_ptr: *mut i32) {
    if ptr.is_null() || out_ptr.is_null() { return; }
    unsafe {
        if let Some(m) = (&*ptr).materials.get(idx as usize) {
            let out = core::slice::from_raw_parts_mut(out_ptr, 8);
            out[0] = m.base_color_image;
            out[1] = m.normal_image;
            out[2] = m.metallic_roughness_image;
            out[3] = m.occlusion_image;
            out[4] = m.emissive_image;
            out[5] = m.alpha_mode as i32;
            out[6] = m.occlusion_tex_coord as i32;
            out[7] = if m.unlit { 1 } else { 0 };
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
    unsafe { (&*ptr).images.get(idx as usize).map_or(core::ptr::null(), |im| im.data.as_ptr()) }
}

#[no_mangle]
pub extern "C" fn glb_image_data_len(ptr: *const ParsedGlb, idx: u32) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { (&*ptr).images.get(idx as usize).map_or(0, |im| im.data.len() as u32) }
}

#[no_mangle]
pub extern "C" fn glb_image_mime_ptr(ptr: *const ParsedGlb, idx: u32) -> *const u8 {
    if ptr.is_null() { return core::ptr::null(); }
    unsafe { (&*ptr).images.get(idx as usize).map_or(core::ptr::null(), |im| im.mime_type.as_ptr()) }
}

#[no_mangle]
pub extern "C" fn glb_image_mime_len(ptr: *const ParsedGlb, idx: u32) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { (&*ptr).images.get(idx as usize).map_or(0, |im| im.mime_type.len() as u32) }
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
            let oi = core::slice::from_raw_parts_mut(out_i32_ptr, 6);
            oi[0] = n.parent;
            oi[1] = n.primitive_start as i32;
            oi[2] = n.primitive_count as i32;
            oi[3] = n.skin_index;
            oi[4] = n.light_index;
            oi[5] = n.camera_index;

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

#[no_mangle]
pub extern "C" fn glb_node_world_det(ptr: *const ParsedGlb, idx: u32) -> f32 {
    if ptr.is_null() { return 1.0; }
    unsafe { (&*ptr).nodes.get(idx as usize).map_or(1.0, |n| n.world_determinant) }
}

#[no_mangle]
pub extern "C" fn glb_light_count(ptr: *const ParsedGlb) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { (&*ptr).lights.len() as u32 }
}

#[no_mangle]
pub extern "C" fn glb_light_copy_f32(ptr: *const ParsedGlb, idx: u32, out_ptr: *mut f32) {
    if ptr.is_null() || out_ptr.is_null() { return; }
    unsafe {
        if let Some(l) = (&*ptr).lights.get(idx as usize) {
            let out = core::slice::from_raw_parts_mut(out_ptr, 8);
            out[0] = l.kind as f32;
            out[1] = l.color[0];
            out[2] = l.color[1];
            out[3] = l.color[2];
            out[4] = l.intensity;
            out[5] = l.range;
            out[6] = l.inner_cone_angle;
            out[7] = l.outer_cone_angle;
        }
    }
}

#[no_mangle]
pub extern "C" fn glb_camera_count(ptr: *const ParsedGlb) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { (&*ptr).cameras.len() as u32 }
}

#[no_mangle]
pub extern "C" fn glb_camera_copy_f32(ptr: *const ParsedGlb, idx: u32, out_ptr: *mut f32) {
    if ptr.is_null() || out_ptr.is_null() { return; }
    unsafe {
        if let Some(c) = (&*ptr).cameras.get(idx as usize) {
            let out = core::slice::from_raw_parts_mut(out_ptr, 5);
            out[0] = c.kind as f32;
            out[1] = c.yfov;
            out[2] = c.aspect_or_xmag;
            out[3] = c.znear;
            out[4] = c.zfar;
        }
    }
}

#[no_mangle]
pub extern "C" fn glb_camera_name_ptr(ptr: *const ParsedGlb, idx: u32) -> *const u8 {
    if ptr.is_null() { return core::ptr::null(); }
    unsafe { (&*ptr).cameras.get(idx as usize).map_or(core::ptr::null(), |c| c.name.as_ptr()) }
}

#[no_mangle]
pub extern "C" fn glb_camera_name_len(ptr: *const ParsedGlb, idx: u32) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { (&*ptr).cameras.get(idx as usize).map_or(0, |c| c.name.len() as u32) }
}

#[no_mangle]
pub extern "C" fn glb_animation_count(ptr: *const ParsedGlb) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { (&*ptr).animations.len() as u32 }
}

#[no_mangle]
pub extern "C" fn glb_animation_name_ptr(ptr: *const ParsedGlb, idx: u32) -> *const u8 {
    if ptr.is_null() { return core::ptr::null(); }
    unsafe { (&*ptr).animations.get(idx as usize).map_or(core::ptr::null(), |a| a.name.as_ptr()) }
}

#[no_mangle]
pub extern "C" fn glb_animation_name_len(ptr: *const ParsedGlb, idx: u32) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { (&*ptr).animations.get(idx as usize).map_or(0, |a| a.name.len() as u32) }
}

#[no_mangle]
pub extern "C" fn glb_animation_duration(ptr: *const ParsedGlb, idx: u32) -> f32 {
    if ptr.is_null() { return 0.0; }
    unsafe { (&*ptr).animations.get(idx as usize).map_or(0.0, |a| a.duration) }
}

#[no_mangle]
pub extern "C" fn glb_skin_count(ptr: *const ParsedGlb) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { (&*ptr).skins.len() as u32 }
}

#[no_mangle]
pub extern "C" fn glb_skin_joints_ptr(ptr: *const ParsedGlb, idx: u32) -> *const u32 {
    if ptr.is_null() { return core::ptr::null(); }
    unsafe { (&*ptr).skins.get(idx as usize).map_or(core::ptr::null(), |s| s.joints.as_ptr()) }
}

#[no_mangle]
pub extern "C" fn glb_skin_joints_len(ptr: *const ParsedGlb, idx: u32) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { (&*ptr).skins.get(idx as usize).map_or(0, |s| s.joints.len() as u32) }
}

// ============================================================================
// Built-in 3D Rigid-Body Physics Engine (`PhysicsWorld`)
// ============================================================================

#[no_mangle]
pub extern "C" fn physics_create(initial_capacity: u32) -> *mut PhysicsWorld {
    Box::into_raw(Box::new(PhysicsWorld::new(initial_capacity as usize)))
}

#[no_mangle]
pub extern "C" fn physics_destroy(ptr: *mut PhysicsWorld) {
    if !ptr.is_null() {
        unsafe { drop(Box::from_raw(ptr)) };
    }
}

#[no_mangle]
pub extern "C" fn physics_clear(ptr: *mut PhysicsWorld) {
    if !ptr.is_null() {
        unsafe { (&mut *ptr).clear() };
    }
}

#[no_mangle]
pub extern "C" fn physics_body_count(ptr: *const PhysicsWorld) -> u32 {
    if ptr.is_null() { return 0; }
    unsafe { (&*ptr).body_count() }
}

#[no_mangle]
pub extern "C" fn physics_set_bounds(ptr: *mut PhysicsWorld, floor_y: f32, arena_half_extent: f32) {
    if !ptr.is_null() {
        unsafe { (&mut *ptr).set_bounds(floor_y, arena_half_extent) };
    }
}

#[no_mangle]
pub extern "C" fn physics_set_gravity(ptr: *mut PhysicsWorld, gx: f32, gy: f32, gz: f32) {
    if !ptr.is_null() {
        unsafe { (&mut *ptr).set_gravity(gx, gy, gz) };
    }
}

#[no_mangle]
pub extern "C" fn physics_add_body(
    ptr: *mut PhysicsWorld,
    entity_id: u32,
    x: f32,
    y: f32,
    z: f32,
    vx: f32,
    vy: f32,
    vz: f32,
    radius: f32,
    mass: f32,
    restitution: f32,
) -> u32 {
    if ptr.is_null() { return u32::MAX; }
    unsafe {
        (&mut *ptr).add_body(EntityId(entity_id), x, y, z, vx, vy, vz, radius, mass, restitution)
    }
}

#[no_mangle]
pub extern "C" fn physics_apply_explosion(
    ptr: *mut PhysicsWorld,
    cx: f32,
    cy: f32,
    cz: f32,
    radius: f32,
    strength: f32,
) {
    if !ptr.is_null() {
        unsafe { (&mut *ptr).apply_explosion(cx, cy, cz, radius, strength) };
    }
}

#[no_mangle]
pub extern "C" fn physics_apply_vortex(
    ptr: *mut PhysicsWorld,
    cx: f32,
    cy: f32,
    cz: f32,
    strength: f32,
    dt: f32,
) {
    if !ptr.is_null() {
        unsafe { (&mut *ptr).apply_vortex(cx, cy, cz, strength, dt) };
    }
}

#[no_mangle]
pub extern "C" fn physics_step(ptr: *mut PhysicsWorld, world_ptr: *mut World, dt: f32) {
    if !ptr.is_null() && !world_ptr.is_null() {
        unsafe { (&mut *ptr).step(&mut *world_ptr, dt) };
    }
}
