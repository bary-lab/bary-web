//! Zero-dependency binary glTF 2.0 (GLB) parser supporting:
//! - GPU-ready 56-byte interleaved vertices (`pos3, norm3, uv0_2, uv1_2, tangent4`)
//! - Full glTF 2.0 §3.6.2.3 `accessor.sparse` (with or without base `bufferView`, U8/U16/U32 indices)
//! - Morph targets (`primitive.targets` POSITION/NORMAL/TANGENT deltas, `mesh.weights` & `node.weights`)
//! - `KHR_texture_transform` (`offset`, `rotation`, `scale`, `texCoord`)
//! - MikkTSpace/Lengyel Gram-Schmidt tangents with preserved `TANGENT.w` handedness & 0-NaN guarantee
//! - Normalized U8/U16 `TEXCOORD_0` / `COLOR_0`, non-indexed meshes, triangle strips/fans
//! - Negative-scale world determinant tracking (`NegativeScaleTest`)
//! - Optional skeletal skinning attributes (`joints: Vec<u16>`, `weights: Vec<f32>`)
//! - `KHR_draco_mesh_compression` primitive buffer descriptors (decoded cleanly via Draco WASM)
//! - Complete PBR Metallic-Roughness materials (`alphaMode`, `alphaCutoff`, `doubleSided`,
//!   `occlusionTexture` w/ `texCoord` 0/1, `emissiveTexture`, `normalTexture`,
//!   `KHR_materials_emissive_strength`, `KHR_materials_ior`, `KHR_materials_unlit`,
//!   `KHR_materials_clearcoat`)
//! - Keyframe `animations` (`STEP`, `LINEAR`, `CUBICSPLINE` for T/R/S)
//! - Skeletal `skins` (`joints` + `inverseBindMatrices`)
//! - Adversarial zero-panic hardening (checked arithmetic, recursion limit, cyclic node graph detection).

use crate::animation::{AnimInterp, AnimPath, AnimationChannel, AnimationClip};
use crate::math::{Mat4, Vec3};

const GLB_MAGIC: u32 = 0x4654_6C67; // "glTF"
const CHUNK_JSON: u32 = 0x4E4F_534A; // "JSON"
const CHUNK_BIN: u32 = 0x004E_4942; // "BIN\0"
const MAX_JSON_DEPTH: usize = 128;
const MAX_ACCESSOR_COUNT: usize = 8_000_000;
const MAX_SPARSE_NO_BV_FLOATS: usize = 16_000_000;

pub const ALPHA_OPAQUE: u8 = 0;
pub const ALPHA_MASK: u8 = 1;
pub const ALPHA_BLEND: u8 = 2;

pub const LIGHT_DIRECTIONAL: u8 = 0;
pub const LIGHT_POINT: u8 = 1;
pub const LIGHT_SPOT: u8 = 2;

pub const CAMERA_PERSPECTIVE: u8 = 0;
pub const CAMERA_ORTHOGRAPHIC: u8 = 1;

#[derive(Debug, Clone)]
pub struct ParsedCamera {
    pub name: String,
    /// `CAMERA_PERSPECTIVE` (`0`) or `CAMERA_ORTHOGRAPHIC` (`1`).
    pub kind: u8,
    /// Vertical FOV in radians (`perspective.yfov`) or `orthographic.ymag`.
    pub yfov: f32,
    /// Optional aspect ratio (`0.0` = viewport aspect) or `orthographic.xmag`.
    pub aspect_or_xmag: f32,
    pub znear: f32,
    /// Far clip plane (`0.0` = glTF 2.0 infinite perspective projection).
    pub zfar: f32,
}

#[derive(Debug, Clone)]
pub struct ParsedLight {
    /// `LIGHT_DIRECTIONAL` (`0`), `LIGHT_POINT` (`1`), or `LIGHT_SPOT` (`2`).
    pub kind: u8,
    pub color: [f32; 3],
    /// Photometric glTF intensity (`lx` for directional, `cd` for point/spot).
    pub intensity: f32,
    /// Cutoff distance (`0.0` = unbounded per `KHR_lights_punctual` spec).
    pub range: f32,
    /// Spot inner cone half-angle in radians (`0.0..=PI/2`).
    pub inner_cone_angle: f32,
    /// Spot outer cone half-angle in radians (`inner..=PI/2`, default `PI/4`).
    pub outer_cone_angle: f32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GltfError {
    TooShort,
    InvalidMagic,
    UnsupportedVersion(u32),
    MissingJsonChunk,
    InvalidChunk(String),
    InvalidJson(String),
    InvalidAccessor(String),
    CyclicNodeGraph,
}

#[derive(Debug, Clone)]
pub struct ParsedDracoInfo {
    /// Compressed Draco byte slice copied from GLB BIN chunk.
    pub compressed_bytes: Vec<u8>,
    pub attr_position: i32,
    pub attr_normal: i32,
    pub attr_uv0: i32,
    pub attr_uv1: i32,
    pub attr_tangent: i32,
    pub attr_joints: i32,
    pub attr_weights: i32,
}

#[derive(Debug, Clone, Copy)]
pub struct UvTransform {
    pub offset: [f32; 2],
    pub rotation: f32,
    pub scale: [f32; 2],
    pub tex_coord: Option<u8>,
    pub active: bool,
}

impl Default for UvTransform {
    fn default() -> Self {
        Self {
            offset: [0.0, 0.0],
            rotation: 0.0,
            scale: [1.0, 1.0],
            tex_coord: None,
            active: false,
        }
    }
}

impl UvTransform {
    /// Applies Khronos `KHR_texture_transform`: `uv' = T(offset) * R(rotation) * S(scale) * uv`.
    #[inline]
    pub fn apply(self, u: f32, v: f32) -> (f32, f32) {
        if !self.active {
            return (u, v);
        }
        let (s, c) = self.rotation.sin_cos();
        let su = u * self.scale[0];
        let sv = v * self.scale[1];
        (
            su * c + sv * s + self.offset[0],
            -su * s + sv * c + self.offset[1],
        )
    }
}

#[derive(Debug, Clone)]
pub struct ParsedPrimitive {
    /// Interleaved 14 floats (56 bytes) per vertex: pos3, norm3, uv0_2, uv1_2, tangent4.
    /// Empty when `draco.is_some()` (populated by Draco WASM decoder in JS).
    pub vertices: Vec<f32>,
    pub indices: Vec<u32>,
    /// Optional RGBA vertex colors (`COLOR_0`, 4 floats per vertex). Empty if absent.
    pub colors: Vec<f32>,
    /// Optional skinning joint indices (4 x u16 per vertex). Empty if unskinned.
    pub skin_joints: Vec<u16>,
    /// Optional skinning weights (4 x f32 per vertex). Empty if unskinned.
    pub skin_weights: Vec<f32>,
    /// Local bounding sphere `[cx, cy, cz, radius]`.
    pub bounds: [f32; 4],
    /// Local axis-aligned bounding box minimum `[minX, minY, minZ]`.
    pub aabb_min: [f32; 3],
    /// Local axis-aligned bounding box maximum `[maxX, maxY, maxZ]`.
    pub aabb_max: [f32; 3],
    /// Material index in `ParsedGlb::materials`, or `-1` for default material.
    pub material_index: i32,
    /// Present when primitive uses `KHR_draco_mesh_compression`.
    pub draco: Option<ParsedDracoInfo>,
}

#[derive(Debug, Clone)]
pub struct ParsedMaterial {
    pub base_color: [f32; 4],
    pub metallic: f32,
    pub roughness: f32,
    pub emissive: [f32; 3],
    /// `KHR_materials_emissive_strength` multiplier (`>= 0.0`, default `1.0`).
    pub emissive_strength: f32,
    /// `KHR_materials_ior` index of refraction (`0.0` = zero-F0 non-reflective, or `>= 1.0`, default `1.5`).
    pub ior: f32,
    /// `KHR_materials_unlit` constant-color shading mode (default `false`).
    pub unlit: bool,
    /// `KHR_materials_clearcoat` clearcoat layer intensity (`0.0..=1.0`, default `0.0`).
    pub clearcoat: f32,
    /// `KHR_materials_clearcoat` clearcoat layer roughness (`0.0..=1.0`, default `0.0`).
    pub clearcoat_roughness: f32,
    /// `KHR_materials_sheen` linear microfiber sheen color (`[0,0,0]` = disabled).
    pub sheen_color: [f32; 3],
    /// `KHR_materials_sheen` microfiber roughness (`0.0..=1.0`, default `0.0`).
    pub sheen_roughness: f32,
    /// `KHR_materials_specular` dielectric specular intensity multiplier (`0.0..=1.0`, default `1.0`).
    pub specular_factor: f32,
    /// `KHR_materials_specular` dielectric specular RGB tint (`>= 0.0`, default `[1, 1, 1]`).
    pub specular_color: [f32; 3],
    /// `KHR_materials_iridescence` thin-film interference strength (`0.0..=1.0`, default `0.0`).
    pub iridescence: f32,
    /// `KHR_materials_iridescence` thin-film refractive index (`1.0..=3.0`, default `1.3`).
    pub iridescence_ior: f32,
    /// `KHR_materials_iridescence` effective film thickness in nm (default `400.0`).
    pub iridescence_thickness: f32,
    /// `KHR_materials_anisotropy` brushed-surface strength (`0.0..=1.0`, default `0.0`).
    pub anisotropy: f32,
    /// `KHR_materials_anisotropy` tangent-space rotation angle in radians (default `0.0`).
    pub anisotropy_rotation: f32,
    /// `KHR_materials_transmission` dielectric glass transmission factor (`0.0..=1.0`, default `0.0`).
    pub transmission: f32,
    /// `KHR_materials_volume` solid volume thickness in model meters (`>= 0.0`, `0.0` = thin-walled).
    pub thickness_factor: f32,
    /// `KHR_materials_volume` Beer-Lambert attenuation distance in meters (`0.0` sentinel = infinite/none).
    pub attenuation_distance: f32,
    /// `KHR_materials_volume` linear RGB color at `attenuation_distance` (default `[1, 1, 1]`).
    pub attenuation_color: [f32; 3],
    /// `KHR_materials_dispersion` chromatic dispersion strength (`20 / Abbe`, default `0.0`).
    pub dispersion: f32,
    pub alpha_mode: u8,
    pub alpha_cutoff: f32,
    pub double_sided: bool,
    pub occlusion_strength: f32,
    pub occlusion_tex_coord: u8,
    pub base_color_image: i32,
    pub normal_image: i32,
    pub metallic_roughness_image: i32,
    pub occlusion_image: i32,
    pub emissive_image: i32,
    pub uv_transform: UvTransform,
    pub occlusion_uv_transform: UvTransform,
}

#[derive(Debug, Clone)]
pub struct ParsedImage {
    pub data: Vec<u8>,
    pub mime_type: String,
}

#[derive(Debug, Clone)]
pub struct ParsedNode {
    pub parent: i32,
    pub primitive_start: u32,
    pub primitive_count: u32,
    pub skin_index: i32,
    /// Index into `ParsedGlb::lights` via node `extensions.KHR_lights_punctual.light`, or `-1`.
    pub light_index: i32,
    /// Index into `ParsedGlb::cameras` via node `camera`, or `-1`.
    pub camera_index: i32,
    pub translation: [f32; 3],
    pub rotation: [f32; 4],
    pub scale: [f32; 3],
    /// Accumulated 3x3 determinant of this node's world transform (`< 0.0` implies mirrored winding).
    pub world_determinant: f32,
    /// `true` iff `world_determinant < 0.0`.
    pub negative_scale: bool,
}

#[derive(Debug, Clone)]
pub struct ParsedSkin {
    pub joints: Vec<u32>,
    /// Flat 16 floats per joint (`inverseBindMatrices`).
    pub inverse_bind_matrices: Vec<f32>,
}

#[derive(Debug, Clone)]
pub struct ParsedGlb {
    pub primitives: Vec<ParsedPrimitive>,
    pub materials: Vec<ParsedMaterial>,
    pub images: Vec<ParsedImage>,
    pub nodes: Vec<ParsedNode>,
    pub animations: Vec<AnimationClip>,
    pub skins: Vec<ParsedSkin>,
    pub lights: Vec<ParsedLight>,
    pub cameras: Vec<ParsedCamera>,
}

/// Flips triangle winding order in place (`(i0, i1, i2) -> (i0, i2, i1)`) for static negative-scale meshes.
pub fn flip_triangle_winding(indices: &mut [u32]) {
    for tri in indices.as_chunks_mut::<3>().0 {
        tri.swap(1, 2);
    }
}

// ============================================================================
// Minimal RFC 8259 JSON parser (zero external crate dependencies, depth-capped)
// ============================================================================

#[derive(Debug, Clone)]
enum Json {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<Json>),
    Obj(Vec<(String, Json)>),
}

impl Json {
    fn get(&self, key: &str) -> Option<&Json> {
        match self {
            Json::Obj(entries) => entries.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }

    fn as_arr(&self) -> Option<&[Json]> {
        match self {
            Json::Arr(a) => Some(a),
            _ => None,
        }
    }

    fn as_str(&self) -> Option<&str> {
        match self {
            Json::Str(s) => Some(s.as_str()),
            _ => None,
        }
    }

    fn as_bool(&self) -> Option<bool> {
        match self {
            Json::Bool(b) => Some(*b),
            _ => None,
        }
    }

    fn as_f64(&self) -> Option<f64> {
        match self {
            Json::Num(n) if n.is_finite() => Some(*n),
            _ => None,
        }
    }

    fn as_u32(&self) -> Option<u32> {
        let n = self.as_f64()?;
        if !(0.0..=(u32::MAX as f64)).contains(&n) || n.fract() != 0.0 {
            return None;
        }
        Some(n as u32)
    }

    fn as_i32(&self) -> Option<i32> {
        let n = self.as_f64()?;
        if !((i32::MIN as f64)..=(i32::MAX as f64)).contains(&n) || n.fract() != 0.0 {
            return None;
        }
        Some(n as i32)
    }

    fn as_usize(&self) -> Option<usize> {
        let n = self.as_f64()?;
        if !(0.0..=(u32::MAX as f64)).contains(&n) || n.fract() != 0.0 {
            return None;
        }
        Some(n as usize)
    }

    fn as_f32(&self) -> Option<f32> {
        let n = self.as_f64()?;
        let v = n as f32;
        if v.is_finite() { Some(v) } else { None }
    }
}

fn parse_opt_usize(obj: &Json, key: &str, default: usize) -> Result<usize, GltfError> {
    match obj.get(key) {
        None => Ok(default),
        Some(v) => v
            .as_usize()
            .ok_or_else(|| GltfError::InvalidAccessor(format!("invalid non-negative integer for '{}'", key))),
    }
}

fn parse_req_usize(obj: &Json, key: &str) -> Result<usize, GltfError> {
    obj.get(key)
        .and_then(Json::as_usize)
        .ok_or_else(|| GltfError::InvalidAccessor(format!("missing or invalid '{}'", key)))
}

fn parse_req_u32(obj: &Json, key: &str) -> Result<u32, GltfError> {
    obj.get(key)
        .and_then(Json::as_u32)
        .ok_or_else(|| GltfError::InvalidAccessor(format!("missing or invalid '{}'", key)))
}

struct JsonParser<'a> {
    bytes: &'a [u8],
    pos: usize,
    depth: usize,
}

impl<'a> JsonParser<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, pos: 0, depth: 0 }
    }

    fn skip_ws(&mut self) {
        while self.pos < self.bytes.len() {
            match self.bytes[self.pos] {
                b' ' | b'\n' | b'\r' | b'\t' => self.pos += 1,
                _ => break,
            }
        }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn parse_value(&mut self) -> Result<Json, GltfError> {
        self.skip_ws();
        let Some(b) = self.peek() else {
            return Err(GltfError::InvalidJson("unexpected EOF".into()));
        };
        match b {
            b'{' => self.parse_object(),
            b'[' => self.parse_array(),
            b'"' => self.parse_string().map(Json::Str),
            b't' => self.parse_literal(b"true", Json::Bool(true)),
            b'f' => self.parse_literal(b"false", Json::Bool(false)),
            b'n' => self.parse_literal(b"null", Json::Null),
            b'-' | b'0'..=b'9' => self.parse_number(),
            _ => Err(GltfError::InvalidJson(format!("unexpected byte {} at {}", b, self.pos))),
        }
    }

    fn parse_literal(&mut self, lit: &[u8], val: Json) -> Result<Json, GltfError> {
        if self.bytes[self.pos..].starts_with(lit) {
            self.pos += lit.len();
            Ok(val)
        } else {
            Err(GltfError::InvalidJson(format!("invalid literal at {}", self.pos)))
        }
    }

    fn parse_string(&mut self) -> Result<String, GltfError> {
        if self.peek() != Some(b'"') {
            return Err(GltfError::InvalidJson("expected '\"'".into()));
        }
        self.pos += 1;
        let mut out = String::new();
        while self.pos < self.bytes.len() {
            let b = self.bytes[self.pos];
            self.pos += 1;
            if b == b'"' {
                return Ok(out);
            }
            if b == b'\\' {
                if self.pos >= self.bytes.len() {
                    return Err(GltfError::InvalidJson("unterminated escape".into()));
                }
                let esc = self.bytes[self.pos];
                self.pos += 1;
                match esc {
                    b'"' => out.push('"'),
                    b'\\' => out.push('\\'),
                    b'/' => out.push('/'),
                    b'b' => out.push('\u{0008}'),
                    b'f' => out.push('\u{000C}'),
                    b'n' => out.push('\n'),
                    b'r' => out.push('\r'),
                    b't' => out.push('\t'),
                    b'u' => {
                        if self.pos + 4 > self.bytes.len() {
                            return Err(GltfError::InvalidJson("short unicode escape".into()));
                        }
                        let hex = core::str::from_utf8(&self.bytes[self.pos..self.pos + 4])
                            .map_err(|_| GltfError::InvalidJson("invalid utf8 in escape".into()))?;
                        let code = u32::from_str_radix(hex, 16)
                            .map_err(|_| GltfError::InvalidJson("invalid hex escape".into()))?;
                        if let Some(ch) = char::from_u32(code) {
                            out.push(ch);
                        }
                        self.pos += 4;
                    }
                    _ => return Err(GltfError::InvalidJson("unknown escape".into())),
                }
            } else if b < 0x80 {
                if b < 0x20 {
                    return Err(GltfError::InvalidJson("unescaped control character in string".into()));
                }
                out.push(b as char);
            } else {
                let start = self.pos - 1;
                while self.pos < self.bytes.len() && (self.bytes[self.pos] & 0xC0) == 0x80 {
                    self.pos += 1;
                }
                let s = core::str::from_utf8(&self.bytes[start..self.pos])
                    .map_err(|_| GltfError::InvalidJson("invalid utf8".into()))?;
                out.push_str(s);
            }
        }
        Err(GltfError::InvalidJson("unterminated string".into()))
    }

    fn parse_number(&mut self) -> Result<Json, GltfError> {
        let start = self.pos;
        if self.peek() == Some(b'-') {
            self.pos += 1;
        }
        while let Some(b) = self.peek() {
            match b {
                b'0'..=b'9' | b'.' | b'e' | b'E' | b'+' | b'-' => self.pos += 1,
                _ => break,
            }
        }
        let s = core::str::from_utf8(&self.bytes[start..self.pos])
            .map_err(|_| GltfError::InvalidJson("invalid number bytes".into()))?;
        let n = s
            .parse::<f64>()
            .map_err(|_| GltfError::InvalidJson(format!("invalid number '{}'", s)))?;
        if !n.is_finite() {
            return Err(GltfError::InvalidJson(format!("non-finite number '{}'", s)));
        }
        Ok(Json::Num(n))
    }

    fn parse_array(&mut self) -> Result<Json, GltfError> {
        if self.depth >= MAX_JSON_DEPTH {
            return Err(GltfError::InvalidJson("max JSON nesting depth exceeded".into()));
        }
        self.depth += 1;
        self.pos += 1;
        let mut items = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b']') {
            self.pos += 1;
            self.depth -= 1;
            return Ok(Json::Arr(items));
        }
        loop {
            let val = self.parse_value()?;
            items.push(val);
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b']') => {
                    self.pos += 1;
                    self.depth -= 1;
                    return Ok(Json::Arr(items));
                }
                _ => {
                    self.depth -= 1;
                    return Err(GltfError::InvalidJson("expected ',' or ']'".into()));
                }
            }
        }
    }

    fn parse_object(&mut self) -> Result<Json, GltfError> {
        if self.depth >= MAX_JSON_DEPTH {
            return Err(GltfError::InvalidJson("max JSON nesting depth exceeded".into()));
        }
        self.depth += 1;
        self.pos += 1;
        let mut entries = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            self.depth -= 1;
            return Ok(Json::Obj(entries));
        }
        loop {
            self.skip_ws();
            let key = self.parse_string()?;
            self.skip_ws();
            if self.peek() != Some(b':') {
                self.depth -= 1;
                return Err(GltfError::InvalidJson("expected ':'".into()));
            }
            self.pos += 1;
            let val = self.parse_value()?;
            entries.push((key, val));
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b'}') => {
                    self.pos += 1;
                    self.depth -= 1;
                    return Ok(Json::Obj(entries));
                }
                _ => {
                    self.depth -= 1;
                    return Err(GltfError::InvalidJson("expected ',' or '}'".into()));
                }
            }
        }
    }
}

// ============================================================================
// Binary helpers & glTF 2.0 Accessor / Sparse Accessor Decoding
// ============================================================================

#[inline]
fn read_u32_le(bytes: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]])
}

#[inline]
fn read_u16_le(bytes: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([bytes[off], bytes[off + 1]])
}

#[inline]
fn read_i16_le(bytes: &[u8], off: usize) -> i16 {
    i16::from_le_bytes([bytes[off], bytes[off + 1]])
}

#[inline]
fn read_f32_le(bytes: &[u8], off: usize) -> f32 {
    f32::from_le_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]])
}

struct BufferViewInfo {
    byte_offset: usize,
    byte_length: usize,
    byte_stride: usize,
}

impl BufferViewInfo {
    fn checked_bounds(&self, bin_len: usize) -> Result<(usize, usize), GltfError> {
        let end = self
            .byte_offset
            .checked_add(self.byte_length)
            .ok_or_else(|| GltfError::InvalidAccessor("bufferView offset+length overflow".into()))?;
        if end > bin_len {
            return Err(GltfError::InvalidAccessor("bufferView exceeds BIN chunk length".into()));
        }
        Ok((self.byte_offset, end))
    }
}

struct SparseAccessorInfo {
    count: usize,
    indices_buffer_view: usize,
    indices_byte_offset: usize,
    indices_component_type: u32,
    values_buffer_view: usize,
    values_byte_offset: usize,
}

struct AccessorInfo {
    buffer_view: Option<usize>,
    byte_offset: usize,
    component_type: u32,
    count: usize,
    components: usize,
    normalized: bool,
    sparse: Option<SparseAccessorInfo>,
}

fn component_size(component_type: u32) -> Result<usize, GltfError> {
    match component_type {
        5120 | 5121 => Ok(1),
        5122 | 5123 => Ok(2),
        5125 | 5126 => Ok(4),
        _ => Err(GltfError::InvalidAccessor(format!("unsupported componentType {}", component_type))),
    }
}

fn type_components(ty: &str) -> Result<usize, GltfError> {
    match ty {
        "SCALAR" => Ok(1),
        "VEC2" => Ok(2),
        "VEC3" => Ok(3),
        "VEC4" => Ok(4),
        "MAT2" => Ok(4),
        "MAT3" => Ok(9),
        "MAT4" => Ok(16),
        _ => Err(GltfError::InvalidAccessor(format!("unsupported accessor type {}", ty))),
    }
}

#[inline]
fn decode_component_f32(bin: &[u8], off: usize, component_type: u32, normalized: bool) -> f32 {
    match component_type {
        5126 => read_f32_le(bin, off),
        5121 => {
            let raw = bin[off] as f32;
            if normalized { raw / 255.0 } else { raw }
        }
        5120 => {
            let raw = (bin[off] as i8) as f32;
            if normalized { (raw / 127.0).max(-1.0) } else { raw }
        }
        5123 => {
            let raw = read_u16_le(bin, off) as f32;
            if normalized { raw / 65535.0 } else { raw }
        }
        5122 => {
            let raw = read_i16_le(bin, off) as f32;
            if normalized { (raw / 32767.0).max(-1.0) } else { raw }
        }
        5125 => read_u32_le(bin, off) as f32,
        _ => 0.0,
    }
}

/// Decodes and validates sparse indices per glTF 2.0 §3.6.2.3.
/// Every index is strictly verified to be `< acc_count` and within BIN/bufferView bounds.
fn decode_sparse_indices(
    bin: &[u8],
    views: &[BufferViewInfo],
    sp: &SparseAccessorInfo,
    acc_count: usize,
) -> Result<Vec<usize>, GltfError> {
    if sp.count > acc_count {
        return Err(GltfError::InvalidAccessor("sparse count exceeds accessor count".into()));
    }
    let idx_sz = match sp.indices_component_type {
        5121 => 1usize,
        5123 => 2usize,
        5125 => 4usize,
        other => {
            return Err(GltfError::InvalidAccessor(format!(
                "invalid sparse indices componentType {}",
                other
            )));
        }
    };
    let bv = views
        .get(sp.indices_buffer_view)
        .ok_or_else(|| GltfError::InvalidAccessor("sparse indices bufferView OOB".into()))?;
    let (bv_start, bv_end) = bv.checked_bounds(bin.len())?;
    let base = bv_start
        .checked_add(sp.indices_byte_offset)
        .ok_or_else(|| GltfError::InvalidAccessor("sparse indices byteOffset overflow".into()))?;
    let byte_span = sp
        .count
        .checked_mul(idx_sz)
        .ok_or_else(|| GltfError::InvalidAccessor("sparse indices byte span overflow".into()))?;
    let end = base
        .checked_add(byte_span)
        .ok_or_else(|| GltfError::InvalidAccessor("sparse indices end overflow".into()))?;
    if end > bv_end {
        return Err(GltfError::InvalidAccessor("sparse indices out of bufferView bounds".into()));
    }

    let mut out = Vec::with_capacity(sp.count);
    for i in 0..sp.count {
        let off = base + i * idx_sz;
        let target = match sp.indices_component_type {
            5121 => bin[off] as usize,
            5123 => read_u16_le(bin, off) as usize,
            5125 => read_u32_le(bin, off) as usize,
            _ => unreachable!(),
        };
        if target >= acc_count {
            return Err(GltfError::InvalidAccessor(format!(
                "sparse index {} out of range (accessor count {})",
                target, acc_count
            )));
        }
        out.push(target);
    }
    Ok(out)
}

/// Validates accessor element layout against `bufferView` and `bin` bounds with overflow-safe arithmetic.
fn validate_accessor_span(
    bin_len: usize,
    bv: &BufferViewInfo,
    acc_byte_offset: usize,
    count: usize,
    elem_size: usize,
) -> Result<(usize, usize), GltfError> {
    let (bv_start, bv_end) = bv.checked_bounds(bin_len)?;
    let stride = if bv.byte_stride > 0 {
        if bv.byte_stride < elem_size {
            return Err(GltfError::InvalidAccessor("bufferView byteStride smaller than element size".into()));
        }
        bv.byte_stride
    } else {
        elem_size
    };
    let base = bv_start
        .checked_add(acc_byte_offset)
        .ok_or_else(|| GltfError::InvalidAccessor("accessor byteOffset overflow".into()))?;
    if count > 0 {
        let last_off = (count - 1)
            .checked_mul(stride)
            .and_then(|s| s.checked_add(elem_size))
            .and_then(|s| base.checked_add(s))
            .ok_or_else(|| GltfError::InvalidAccessor("accessor span overflow".into()))?;
        if last_off > bv_end {
            return Err(GltfError::InvalidAccessor("accessor read out of bufferView/BIN bounds".into()));
        }
    } else if base > bv_end {
        return Err(GltfError::InvalidAccessor("accessor base out of bufferView bounds".into()));
    }
    Ok((base, stride))
}

/// Reads an accessor as normalized/float `f32` values (supports F32, U8, I8, U16, I16, U32, and `accessor.sparse`).
fn read_accessor_f32_flex(
    bin: &[u8],
    views: &[BufferViewInfo],
    accessors: &[AccessorInfo],
    idx: usize,
    expected_comps: Option<usize>,
) -> Result<Vec<f32>, GltfError> {
    let acc = accessors.get(idx).ok_or_else(|| GltfError::InvalidAccessor("accessor OOB".into()))?;
    if acc.count > MAX_ACCESSOR_COUNT {
        return Err(GltfError::InvalidAccessor("accessor count exceeds safety limit".into()));
    }
    if let Some(exp) = expected_comps {
        if acc.components != exp {
            return Err(GltfError::InvalidAccessor(format!(
                "expected {} comps, got {}",
                exp, acc.components
            )));
        }
    }
    let total_floats = acc
        .count
        .checked_mul(acc.components)
        .ok_or_else(|| GltfError::InvalidAccessor("accessor float count overflow".into()))?;
    if total_floats > MAX_SPARSE_NO_BV_FLOATS {
        return Err(GltfError::InvalidAccessor("accessor allocation exceeds safety limit".into()));
    }

    let comp_sz = component_size(acc.component_type)?;
    let elem_size = acc.components * comp_sz;

    let mut out = if let Some(bv_idx) = acc.buffer_view {
        let bv = views.get(bv_idx).ok_or_else(|| GltfError::InvalidAccessor("bufferView OOB".into()))?;
        let (base, stride) = validate_accessor_span(bin.len(), bv, acc.byte_offset, acc.count, elem_size)?;
        let mut buf = Vec::with_capacity(total_floats);
        for i in 0..acc.count {
            let off = base + i * stride;
            for c in 0..acc.components {
                buf.push(decode_component_f32(bin, off + c * comp_sz, acc.component_type, acc.normalized));
            }
        }
        buf
    } else {
        vec![0.0f32; total_floats]
    };

    // Apply glTF 2.0 §3.6.2.3 sparse overrides if present
    if let Some(sp) = &acc.sparse {
        let indices = decode_sparse_indices(bin, views, sp, acc.count)?;
        let vbv = views
            .get(sp.values_buffer_view)
            .ok_or_else(|| GltfError::InvalidAccessor("sparse values bufferView OOB".into()))?;
        let (vbv_start, vbv_end) = vbv.checked_bounds(bin.len())?;
        let vbase = vbv_start
            .checked_add(sp.values_byte_offset)
            .ok_or_else(|| GltfError::InvalidAccessor("sparse values byteOffset overflow".into()))?;
        let vspan = sp
            .count
            .checked_mul(elem_size)
            .ok_or_else(|| GltfError::InvalidAccessor("sparse values byte span overflow".into()))?;
        let vend = vbase
            .checked_add(vspan)
            .ok_or_else(|| GltfError::InvalidAccessor("sparse values end overflow".into()))?;
        if vend > vbv_end {
            return Err(GltfError::InvalidAccessor("sparse values out of bufferView bounds".into()));
        }
        for (si, &target_elem) in indices.iter().enumerate() {
            let src_off = vbase + si * elem_size;
            let dst_off = target_elem * acc.components;
            for c in 0..acc.components {
                out[dst_off + c] = decode_component_f32(
                    bin,
                    src_off + c * comp_sz,
                    acc.component_type,
                    acc.normalized,
                );
            }
        }
    }

    Ok(out)
}

fn read_accessor_joints_u16(
    bin: &[u8],
    views: &[BufferViewInfo],
    accessors: &[AccessorInfo],
    idx: usize,
) -> Result<Vec<u16>, GltfError> {
    let acc = accessors.get(idx).ok_or_else(|| GltfError::InvalidAccessor("joints accessor OOB".into()))?;
    if acc.components != 4 {
        return Err(GltfError::InvalidAccessor("JOINTS_0 accessor must be VEC4".into()));
    }
    if acc.count > MAX_ACCESSOR_COUNT {
        return Err(GltfError::InvalidAccessor("joints count exceeds safety limit".into()));
    }
    let comp_sz = component_size(acc.component_type)?;
    let elem_size = 4 * comp_sz;

    let mut out = if let Some(bv_idx) = acc.buffer_view {
        let bv = views.get(bv_idx).ok_or_else(|| GltfError::InvalidAccessor("joints bufferView OOB".into()))?;
        let (base, stride) = validate_accessor_span(bin.len(), bv, acc.byte_offset, acc.count, elem_size)?;
        let mut buf = Vec::with_capacity(acc.count * 4);
        for i in 0..acc.count {
            let off = base + i * stride;
            for c in 0..4 {
                let co = off + c * comp_sz;
                let j = match acc.component_type {
                    5121 => bin[co] as u16,
                    5123 => read_u16_le(bin, co),
                    5125 => read_u32_le(bin, co) as u16,
                    _ => return Err(GltfError::InvalidAccessor("invalid JOINTS_0 componentType".into())),
                };
                buf.push(j);
            }
        }
        buf
    } else {
        vec![0u16; acc.count * 4]
    };

    if let Some(sp) = &acc.sparse {
        let indices = decode_sparse_indices(bin, views, sp, acc.count)?;
        let vbv = views
            .get(sp.values_buffer_view)
            .ok_or_else(|| GltfError::InvalidAccessor("sparse joints values bufferView OOB".into()))?;
        let (vbv_start, vbv_end) = vbv.checked_bounds(bin.len())?;
        let vbase = vbv_start
            .checked_add(sp.values_byte_offset)
            .ok_or_else(|| GltfError::InvalidAccessor("sparse joints byteOffset overflow".into()))?;
        let vend = sp
            .count
            .checked_mul(elem_size)
            .and_then(|s| vbase.checked_add(s))
            .ok_or_else(|| GltfError::InvalidAccessor("sparse joints span overflow".into()))?;
        if vend > vbv_end {
            return Err(GltfError::InvalidAccessor("sparse joints values OOB".into()));
        }
        for (si, &target_elem) in indices.iter().enumerate() {
            let src_off = vbase + si * elem_size;
            let dst_off = target_elem * 4;
            for c in 0..4 {
                let co = src_off + c * comp_sz;
                out[dst_off + c] = match acc.component_type {
                    5121 => bin[co] as u16,
                    5123 => read_u16_le(bin, co),
                    5125 => read_u32_le(bin, co) as u16,
                    _ => return Err(GltfError::InvalidAccessor("invalid sparse JOINTS_0 componentType".into())),
                };
            }
        }
    }
    Ok(out)
}

fn read_accessor_indices(
    bin: &[u8],
    views: &[BufferViewInfo],
    accessors: &[AccessorInfo],
    idx: usize,
) -> Result<Vec<u32>, GltfError> {
    let acc = accessors.get(idx).ok_or_else(|| GltfError::InvalidAccessor("index accessor OOB".into()))?;
    if acc.components != 1 {
        return Err(GltfError::InvalidAccessor("index accessor must be SCALAR".into()));
    }
    if acc.count > MAX_ACCESSOR_COUNT {
        return Err(GltfError::InvalidAccessor("index accessor count exceeds safety limit".into()));
    }
    let comp_sz = match acc.component_type {
        5121 => 1usize,
        5123 => 2usize,
        5125 => 4usize,
        _ => return Err(GltfError::InvalidAccessor("invalid index componentType".into())),
    };

    let mut out = if let Some(bv_idx) = acc.buffer_view {
        let bv = views.get(bv_idx).ok_or_else(|| GltfError::InvalidAccessor("index bufferView OOB".into()))?;
        let (base, stride) = validate_accessor_span(bin.len(), bv, acc.byte_offset, acc.count, comp_sz)?;
        let mut buf = Vec::with_capacity(acc.count);
        for i in 0..acc.count {
            let off = base + i * stride;
            let val = match acc.component_type {
                5121 => bin[off] as u32,
                5123 => read_u16_le(bin, off) as u32,
                5125 => read_u32_le(bin, off),
                _ => unreachable!(),
            };
            buf.push(val);
        }
        buf
    } else {
        vec![0u32; acc.count]
    };

    if let Some(sp) = &acc.sparse {
        let sparse_indices = decode_sparse_indices(bin, views, sp, acc.count)?;
        let vbv = views
            .get(sp.values_buffer_view)
            .ok_or_else(|| GltfError::InvalidAccessor("sparse index values bufferView OOB".into()))?;
        let (vbv_start, vbv_end) = vbv.checked_bounds(bin.len())?;
        let vbase = vbv_start
            .checked_add(sp.values_byte_offset)
            .ok_or_else(|| GltfError::InvalidAccessor("sparse index byteOffset overflow".into()))?;
        let vend = sp
            .count
            .checked_mul(comp_sz)
            .and_then(|s| vbase.checked_add(s))
            .ok_or_else(|| GltfError::InvalidAccessor("sparse index span overflow".into()))?;
        if vend > vbv_end {
            return Err(GltfError::InvalidAccessor("sparse index values OOB".into()));
        }
        for (si, &target_elem) in sparse_indices.iter().enumerate() {
            let src_off = vbase + si * comp_sz;
            out[target_elem] = match acc.component_type {
                5121 => bin[src_off] as u32,
                5123 => read_u16_le(bin, src_off) as u32,
                5125 => read_u32_le(bin, src_off),
                _ => unreachable!(),
            };
        }
    }

    Ok(out)
}

// ============================================================================
// Geometry Normal, Tangent (MikkTSpace/Lengyel), and Bounds Computation
// ============================================================================

#[inline]
fn is_finite_vec3(v: Vec3) -> bool {
    v.x.is_finite() && v.y.is_finite() && v.z.is_finite()
}

#[inline]
fn safe_unit_normal(v: Vec3) -> Vec3 {
    if is_finite_vec3(v) {
        let len_sq = v.length_sq();
        if len_sq > 1e-12 && len_sq.is_finite() {
            return v.scale(1.0 / len_sq.sqrt());
        }
    }
    Vec3::new(0.0, 1.0, 0.0)
}

#[inline]
fn safe_orthonormal_tangent(n: Vec3) -> Vec3 {
    let helper = if n.y.abs() < 0.99 {
        Vec3::new(0.0, 1.0, 0.0)
    } else {
        Vec3::new(1.0, 0.0, 0.0)
    };
    let c = helper.cross(n);
    let len_sq = c.length_sq();
    if len_sq > 1e-12 && len_sq.is_finite() {
        c.scale(1.0 / len_sq.sqrt())
    } else {
        Vec3::new(1.0, 0.0, 0.0)
    }
}

fn sanitize_normals(normals: &mut [f32]) {
    for chunk in normals.as_chunks_mut::<3>().0 {
        let nn = safe_unit_normal(Vec3::new(chunk[0], chunk[1], chunk[2]));
        chunk[0] = nn.x;
        chunk[1] = nn.y;
        chunk[2] = nn.z;
    }
}

/// Computes area-weighted smooth normals while safely skipping zero-area, collinear,
/// duplicate-vertex, or non-finite triangles (guaranteed unit-length, 0 NaN).
fn compute_smooth_normals(positions: &[f32], indices: &[u32]) -> Vec<f32> {
    let vcount = positions.len() / 3;
    let mut normals = vec![0.0f32; vcount * 3];
    for tri in indices.as_chunks::<3>().0 {
        let i0 = tri[0] as usize;
        let i1 = tri[1] as usize;
        let i2 = tri[2] as usize;
        if i0 >= vcount || i1 >= vcount || i2 >= vcount {
            continue;
        }
        if i0 == i1 || i1 == i2 || i2 == i0 {
            continue;
        }
        let p0 = Vec3::new(positions[i0 * 3], positions[i0 * 3 + 1], positions[i0 * 3 + 2]);
        let p1 = Vec3::new(positions[i1 * 3], positions[i1 * 3 + 1], positions[i1 * 3 + 2]);
        let p2 = Vec3::new(positions[i2 * 3], positions[i2 * 3 + 1], positions[i2 * 3 + 2]);
        if !is_finite_vec3(p0) || !is_finite_vec3(p1) || !is_finite_vec3(p2) {
            continue;
        }
        let e1 = p1.sub(p0);
        let e2 = p2.sub(p0);
        let n = e1.cross(e2);
        let len_sq = n.length_sq();
        if !is_finite_vec3(n) || len_sq <= 1e-20 || !len_sq.is_finite() {
            continue;
        }
        for idx in [i0, i1, i2] {
            normals[idx * 3] += n.x;
            normals[idx * 3 + 1] += n.y;
            normals[idx * 3 + 2] += n.z;
        }
    }
    sanitize_normals(&mut normals);
    normals
}

/// Ensures provided `TANGENT` (`VEC4`) attributes remain unit-length, Gram-Schmidt orthogonal to `N`,
/// finite, and preserve exact handedness sign (`+1.0` or `-1.0`).
fn sanitize_tangents(normals: &[f32], tangents: &mut [f32]) {
    let vcount = normals.len() / 3;
    for v in 0..vcount {
        let n = safe_unit_normal(Vec3::new(normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2]));
        let raw_t = Vec3::new(tangents[v * 4], tangents[v * 4 + 1], tangents[v * 4 + 2]);
        let raw_w = tangents[v * 4 + 3];
        let w = if raw_w.is_finite() && raw_w < 0.0 { -1.0 } else { 1.0 };

        let final_t = if is_finite_vec3(raw_t) {
            let ortho = raw_t.sub(n.scale(n.dot(raw_t)));
            let len_sq = ortho.length_sq();
            if len_sq > 1e-10 && len_sq.is_finite() {
                ortho.scale(1.0 / len_sq.sqrt())
            } else {
                safe_orthonormal_tangent(n)
            }
        } else {
            safe_orthonormal_tangent(n)
        };

        tangents[v * 4] = final_t.x;
        tangents[v * 4 + 1] = final_t.y;
        tangents[v * 4 + 2] = final_t.z;
        tangents[v * 4 + 3] = w;
    }
}

/// Computes Lengyel/MikkTSpace-style Gram-Schmidt orthogonalized tangents + handedness `w` (`±1.0`)
/// from positions, normals, and UV0, with safe orthonormal fallback guaranteeing 0 NaN and unit length.
fn compute_tangents(positions: &[f32], normals: &[f32], uvs: &[f32], indices: &[u32]) -> Vec<f32> {
    let vcount = positions.len() / 3;
    let mut tan1 = vec![0.0f32; vcount * 3];
    let mut tan2 = vec![0.0f32; vcount * 3];

    if uvs.len() == vcount * 2 {
        for tri in indices.as_chunks::<3>().0 {
            let i0 = tri[0] as usize;
            let i1 = tri[1] as usize;
            let i2 = tri[2] as usize;
            if i0 >= vcount || i1 >= vcount || i2 >= vcount {
                continue;
            }
            if i0 == i1 || i1 == i2 || i2 == i0 {
                continue;
            }
            let p0 = Vec3::new(positions[i0 * 3], positions[i0 * 3 + 1], positions[i0 * 3 + 2]);
            let p1 = Vec3::new(positions[i1 * 3], positions[i1 * 3 + 1], positions[i1 * 3 + 2]);
            let p2 = Vec3::new(positions[i2 * 3], positions[i2 * 3 + 1], positions[i2 * 3 + 2]);
            if !is_finite_vec3(p0) || !is_finite_vec3(p1) || !is_finite_vec3(p2) {
                continue;
            }
            let e1 = p1.sub(p0);
            let e2 = p2.sub(p0);
            let tri_area = e1.cross(e2).length();
            if !tri_area.is_finite() || tri_area <= 1e-10 {
                continue;
            }

            let u0 = uvs[i0 * 2];
            let v0 = uvs[i0 * 2 + 1];
            let u1 = uvs[i1 * 2];
            let v1 = uvs[i1 * 2 + 1];
            let u2 = uvs[i2 * 2];
            let v2 = uvs[i2 * 2 + 1];
            if !(u0.is_finite() && v0.is_finite() && u1.is_finite() && v1.is_finite() && u2.is_finite() && v2.is_finite()) {
                continue;
            }

            let du1 = u1 - u0;
            let dv1 = v1 - v0;
            let du2 = u2 - u0;
            let dv2 = v2 - v0;
            let det = du1 * dv2 - du2 * dv1;
            if !det.is_finite() || det.abs() < 1e-8 {
                continue;
            }
            let inv_det = 1.0 / det;
            let sdir = Vec3::new(
                (dv2 * e1.x - dv1 * e2.x) * inv_det,
                (dv2 * e1.y - dv1 * e2.y) * inv_det,
                (dv2 * e1.z - dv1 * e2.z) * inv_det,
            );
            let tdir = Vec3::new(
                (du1 * e2.x - du2 * e1.x) * inv_det,
                (du1 * e2.y - du2 * e1.y) * inv_det,
                (du1 * e2.z - du2 * e1.z) * inv_det,
            );
            if !is_finite_vec3(sdir) || !is_finite_vec3(tdir) {
                continue;
            }
            // Area-weighted accumulation prevents tiny degenerate UV triangles from overpowering neighbors
            let w_area = tri_area;
            for idx in [i0, i1, i2] {
                tan1[idx * 3] += sdir.x * w_area;
                tan1[idx * 3 + 1] += sdir.y * w_area;
                tan1[idx * 3 + 2] += sdir.z * w_area;
                tan2[idx * 3] += tdir.x * w_area;
                tan2[idx * 3 + 1] += tdir.y * w_area;
                tan2[idx * 3 + 2] += tdir.z * w_area;
            }
        }
    }

    let mut tangents = vec![0.0f32; vcount * 4];
    for v in 0..vcount {
        let n = safe_unit_normal(Vec3::new(normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2]));
        let t = Vec3::new(tan1[v * 3], tan1[v * 3 + 1], tan1[v * 3 + 2]);
        let (final_t, handedness) = if is_finite_vec3(t) {
            let ortho = t.sub(n.scale(n.dot(t)));
            let len_sq = ortho.length_sq();
            if len_sq > 1e-10 && len_sq.is_finite() {
                let tn = ortho.scale(1.0 / len_sq.sqrt());
                let b = Vec3::new(tan2[v * 3], tan2[v * 3 + 1], tan2[v * 3 + 2]);
                let w = if is_finite_vec3(b) && n.cross(tn).dot(b) < 0.0 { -1.0 } else { 1.0 };
                (tn, w)
            } else {
                (safe_orthonormal_tangent(n), 1.0)
            }
        } else {
            (safe_orthonormal_tangent(n), 1.0)
        };
        tangents[v * 4] = final_t.x;
        tangents[v * 4 + 1] = final_t.y;
        tangents[v * 4 + 2] = final_t.z;
        tangents[v * 4 + 3] = handedness;
    }
    tangents
}

fn compute_aabb_and_sphere(positions: &[f32]) -> ([f32; 3], [f32; 3], [f32; 4]) {
    if positions.len() < 3 {
        return ([0.0; 3], [0.0; 3], [0.0; 4]);
    }
    let mut min_x = f32::INFINITY;
    let mut min_y = f32::INFINITY;
    let mut min_z = f32::INFINITY;
    let mut max_x = f32::NEG_INFINITY;
    let mut max_y = f32::NEG_INFINITY;
    let mut max_z = f32::NEG_INFINITY;

    for p in positions.as_chunks::<3>().0 {
        if !(p[0].is_finite() && p[1].is_finite() && p[2].is_finite()) {
            continue;
        }
        min_x = min_x.min(p[0]);
        min_y = min_y.min(p[1]);
        min_z = min_z.min(p[2]);
        max_x = max_x.max(p[0]);
        max_y = max_y.max(p[1]);
        max_z = max_z.max(p[2]);
    }
    if !min_x.is_finite() {
        return ([0.0; 3], [0.0; 3], [0.0; 4]);
    }
    let cx = (min_x + max_x) * 0.5;
    let cy = (min_y + max_y) * 0.5;
    let cz = (min_z + max_z) * 0.5;
    let mut max_r2 = 0.0f32;
    for p in positions.as_chunks::<3>().0 {
        if !(p[0].is_finite() && p[1].is_finite() && p[2].is_finite()) {
            continue;
        }
        let dx = p[0] - cx;
        let dy = p[1] - cy;
        let dz = p[2] - cz;
        let r2 = dx * dx + dy * dy + dz * dz;
        if r2.is_finite() && r2 > max_r2 {
            max_r2 = r2;
        }
    }
    ([min_x, min_y, min_z], [max_x, max_y, max_z], [cx, cy, cz, max_r2.sqrt()])
}

fn parse_uv_transform(tex_info: Option<&Json>) -> UvTransform {
    let Some(ext) = tex_info
        .and_then(|o| o.get("extensions"))
        .and_then(|e| e.get("KHR_texture_transform"))
    else {
        return UvTransform::default();
    };
    let mut offset = [0.0f32, 0.0];
    if let Some(arr) = ext.get("offset").and_then(Json::as_arr) {
        if let Some(x) = arr.first().and_then(Json::as_f32) { offset[0] = x; }
        if let Some(y) = arr.get(1).and_then(Json::as_f32) { offset[1] = y; }
    }
    let rotation = ext.get("rotation").and_then(Json::as_f32).unwrap_or(0.0);
    let mut scale = [1.0f32, 1.0];
    if let Some(arr) = ext.get("scale").and_then(Json::as_arr) {
        if let Some(x) = arr.first().and_then(Json::as_f32) { scale[0] = x; }
        if let Some(y) = arr.get(1).and_then(Json::as_f32) { scale[1] = y; }
    }
    let tex_coord = ext.get("texCoord").and_then(Json::as_u32).map(|v| v as u8);
    UvTransform {
        offset,
        rotation,
        scale,
        tex_coord,
        active: true,
    }
}

struct MorphTargetDelta {
    position: Option<Vec<f32>>,
    normal: Option<Vec<f32>>,
    tangent: Option<Vec<f32>>,
}

struct RawPrimitiveSpec {
    material_index: i32,
    positions: Vec<f32>,
    normals: Option<Vec<f32>>,
    uv0: Vec<f32>,
    uv1: Vec<f32>,
    tangents: Option<Vec<f32>>,
    colors: Vec<f32>,
    indices: Vec<u32>,
    skin_joints: Vec<u16>,
    skin_weights: Vec<f32>,
    targets: Vec<MorphTargetDelta>,
    draco: Option<ParsedDracoInfo>,
}

fn finalize_primitive(
    raw: &RawPrimitiveSpec,
    weights: &[f32],
    materials: &[ParsedMaterial],
) -> Result<ParsedPrimitive, GltfError> {
    if let Some(draco) = &raw.draco {
        return Ok(ParsedPrimitive {
            vertices: Vec::new(),
            indices: Vec::new(),
            colors: Vec::new(),
            skin_joints: Vec::new(),
            skin_weights: Vec::new(),
            bounds: [0.0, 0.0, 0.0, 1.0],
            aabb_min: [-1.0, -1.0, -1.0],
            aabb_max: [1.0, 1.0, 1.0],
            material_index: raw.material_index,
            draco: Some(draco.clone()),
        });
    }

    let vcount = raw.positions.len() / 3;
    let mut positions = raw.positions.clone();

    // 1. Apply morph target POSITION deltas
    for (ti, target) in raw.targets.iter().enumerate() {
        let w = weights.get(ti).copied().unwrap_or(0.0);
        if !w.is_finite() || w == 0.0 {
            continue;
        }
        if let Some(dp) = &target.position {
            for (dst, &delta) in positions.iter_mut().zip(dp.iter()) {
                if delta.is_finite() {
                    *dst += delta * w;
                }
            }
        }
    }

    for &p in &positions {
        if !p.is_finite() {
            return Err(GltfError::InvalidAccessor("non-finite vertex position".into()));
        }
    }

    // 2. Apply morph target NORMAL deltas (or recompute smooth normals from morphed positions)
    let normals = if let Some(base_n) = &raw.normals {
        let mut n_out = base_n.clone();
        for (ti, target) in raw.targets.iter().enumerate() {
            let w = weights.get(ti).copied().unwrap_or(0.0);
            if !w.is_finite() || w == 0.0 {
                continue;
            }
            if let Some(dn) = &target.normal {
                for (dst, &delta) in n_out.iter_mut().zip(dn.iter()) {
                    if delta.is_finite() {
                        *dst += delta * w;
                    }
                }
            }
        }
        sanitize_normals(&mut n_out);
        n_out
    } else {
        compute_smooth_normals(&positions, &raw.indices)
    };

    // 3. Apply KHR_texture_transform on UV0 (and UV1 for occlusion if present)
    let mat_ref = if raw.material_index >= 0 {
        materials.get(raw.material_index as usize)
    } else {
        None
    };

    let uv0 = if let Some(tf) = mat_ref.map(|m| m.uv_transform).filter(|t| t.active) {
        let src = if tf.tex_coord == Some(1) { &raw.uv1 } else { &raw.uv0 };
        let mut out = Vec::with_capacity(vcount * 2);
        for pair in src.as_chunks::<2>().0 {
            let (tu, tv) = tf.apply(pair[0], pair[1]);
            out.push(if tu.is_finite() { tu } else { 0.0 });
            out.push(if tv.is_finite() { tv } else { 0.0 });
        }
        out
    } else {
        raw.uv0.clone()
    };

    let uv1 = if let Some(tf) = mat_ref.map(|m| m.occlusion_uv_transform).filter(|t| t.active) {
        let src = if tf.tex_coord == Some(0) { &raw.uv0 } else { &raw.uv1 };
        let mut out = Vec::with_capacity(vcount * 2);
        for pair in src.as_chunks::<2>().0 {
            let (tu, tv) = tf.apply(pair[0], pair[1]);
            out.push(if tu.is_finite() { tu } else { 0.0 });
            out.push(if tv.is_finite() { tv } else { 0.0 });
        }
        out
    } else {
        raw.uv1.clone()
    };

    // 4. Apply morph target TANGENT (VEC3) deltas or generate Lengyel/MikkTSpace tangents
    let tangents = if let Some(base_t) = &raw.tangents {
        let mut t_out = base_t.clone();
        for (ti, target) in raw.targets.iter().enumerate() {
            let w = weights.get(ti).copied().unwrap_or(0.0);
            if !w.is_finite() || w == 0.0 {
                continue;
            }
            if let Some(dt) = &target.tangent {
                for v in 0..vcount {
                    let dx = dt[v * 3];
                    let dy = dt[v * 3 + 1];
                    let dz = dt[v * 3 + 2];
                    if dx.is_finite() && dy.is_finite() && dz.is_finite() {
                        t_out[v * 4] += dx * w;
                        t_out[v * 4 + 1] += dy * w;
                        t_out[v * 4 + 2] += dz * w;
                    }
                }
            }
        }
        sanitize_tangents(&normals, &mut t_out);
        t_out
    } else {
        compute_tangents(&positions, &normals, &uv0, &raw.indices)
    };

    let (aabb_min, aabb_max, bounds) = compute_aabb_and_sphere(&positions);
    let mut vertices = Vec::with_capacity(vcount * 14);
    for v in 0..vcount {
        vertices.push(positions[v * 3]);
        vertices.push(positions[v * 3 + 1]);
        vertices.push(positions[v * 3 + 2]);
        vertices.push(normals[v * 3]);
        vertices.push(normals[v * 3 + 1]);
        vertices.push(normals[v * 3 + 2]);
        vertices.push(uv0[v * 2]);
        vertices.push(uv0[v * 2 + 1]);
        vertices.push(uv1[v * 2]);
        vertices.push(uv1[v * 2 + 1]);
        vertices.push(tangents[v * 4]);
        vertices.push(tangents[v * 4 + 1]);
        vertices.push(tangents[v * 4 + 2]);
        vertices.push(tangents[v * 4 + 3]);
    }

    Ok(ParsedPrimitive {
        vertices,
        indices: raw.indices.clone(),
        colors: raw.colors.clone(),
        skin_joints: raw.skin_joints.clone(),
        skin_weights: raw.skin_weights.clone(),
        bounds,
        aabb_min,
        aabb_max,
        material_index: raw.material_index,
        draco: None,
    })
}

fn convert_primitive_indices(raw_indices: Vec<u32>, mode: u32) -> Vec<u32> {
    match mode {
        5 => {
            // TRIANGLE_STRIP -> TRIANGLES (preserving winding parity on alternating triangles)
            if raw_indices.len() < 3 {
                return Vec::new();
            }
            let mut out = Vec::with_capacity((raw_indices.len() - 2) * 3);
            for i in 0..(raw_indices.len() - 2) {
                if i % 2 == 0 {
                    out.push(raw_indices[i]);
                    out.push(raw_indices[i + 1]);
                    out.push(raw_indices[i + 2]);
                } else {
                    out.push(raw_indices[i + 1]);
                    out.push(raw_indices[i]);
                    out.push(raw_indices[i + 2]);
                }
            }
            out
        }
        6 => {
            // TRIANGLE_FAN -> TRIANGLES
            if raw_indices.len() < 3 {
                return Vec::new();
            }
            let mut out = Vec::with_capacity((raw_indices.len() - 2) * 3);
            for i in 1..(raw_indices.len() - 1) {
                out.push(raw_indices[0]);
                out.push(raw_indices[i]);
                out.push(raw_indices[i + 1]);
            }
            out
        }
        _ => raw_indices,
    }
}

fn detect_node_cycles(children_lists: &[Vec<usize>]) -> Result<(), GltfError> {
    let n = children_lists.len();
    // 0 = unvisited, 1 = on active DFS stack, 2 = finished
    let mut state = vec![0u8; n];
    let mut stack: Vec<(usize, usize)> = Vec::new();

    for start in 0..n {
        if state[start] != 0 {
            continue;
        }
        state[start] = 1;
        stack.push((start, 0));
        while let Some((node, next_edge)) = stack.pop() {
            if next_edge < children_lists[node].len() {
                let child = children_lists[node][next_edge];
                stack.push((node, next_edge + 1));
                if state[child] == 1 {
                    return Err(GltfError::CyclicNodeGraph);
                }
                if state[child] == 0 {
                    state[child] = 1;
                    stack.push((child, 0));
                }
            } else {
                state[node] = 2;
            }
        }
    }
    Ok(())
}

pub fn parse_glb(bytes: &[u8]) -> Result<ParsedGlb, GltfError> {
    if bytes.len() < 20 {
        return Err(GltfError::TooShort);
    }
    let magic = read_u32_le(bytes, 0);
    if magic != GLB_MAGIC {
        return Err(GltfError::InvalidMagic);
    }
    let version = read_u32_le(bytes, 4);
    if version != 2 {
        return Err(GltfError::UnsupportedVersion(version));
    }
    let declared_len = read_u32_le(bytes, 8) as usize;
    if declared_len < 20 || declared_len > bytes.len() {
        return Err(GltfError::TooShort);
    }

    let mut offset = 12usize;
    let mut json_slice: Option<&[u8]> = None;
    let mut bin_slice: &[u8] = &[];

    while offset < declared_len {
        if offset + 8 > declared_len {
            return Err(GltfError::InvalidChunk("truncated chunk header".into()));
        }
        let chunk_len = read_u32_le(bytes, offset) as usize;
        let chunk_type = read_u32_le(bytes, offset + 4);
        offset += 8;
        let chunk_end = offset
            .checked_add(chunk_len)
            .ok_or_else(|| GltfError::InvalidChunk("chunk length overflow".into()))?;
        if chunk_end > declared_len {
            return Err(GltfError::InvalidChunk("chunk length exceeds GLB payload".into()));
        }
        let data = &bytes[offset..chunk_end];
        match chunk_type {
            CHUNK_JSON if json_slice.is_none() => json_slice = Some(data),
            CHUNK_BIN if bin_slice.is_empty() => bin_slice = data,
            _ => {}
        }
        offset = chunk_end;
    }

    let json_bytes = json_slice.ok_or(GltfError::MissingJsonChunk)?;
    let root = JsonParser::new(json_bytes).parse_value()?;
    if !matches!(root, Json::Obj(_)) {
        return Err(GltfError::InvalidJson("glTF root must be a JSON object".into()));
    }

    // 1. Parse bufferViews (strict non-negative offset/length/stride checks)
    let mut buffer_views = Vec::new();
    if let Some(arr) = root.get("bufferViews").and_then(Json::as_arr) {
        for bv in arr {
            let byte_offset = parse_opt_usize(bv, "byteOffset", 0)?;
            let byte_length = parse_req_usize(bv, "byteLength")?;
            let byte_stride = parse_opt_usize(bv, "byteStride", 0)?;
            if byte_offset.checked_add(byte_length).is_none() {
                return Err(GltfError::InvalidAccessor("bufferView offset+length overflow".into()));
            }
            buffer_views.push(BufferViewInfo {
                byte_offset,
                byte_length,
                byte_stride,
            });
        }
    }

    // 2. Parse accessors (including glTF 2.0 §3.6.2.3 sparse descriptors)
    let mut accessors = Vec::new();
    if let Some(arr) = root.get("accessors").and_then(Json::as_arr) {
        for acc in arr {
            let ty = acc.get("type").and_then(Json::as_str).unwrap_or("SCALAR");
            let buffer_view = match acc.get("bufferView") {
                None => None,
                Some(v) => Some(
                    v.as_usize()
                        .ok_or_else(|| GltfError::InvalidAccessor("invalid accessor bufferView".into()))?,
                ),
            };
            let byte_offset = parse_opt_usize(acc, "byteOffset", 0)?;
            let component_type = parse_req_u32(acc, "componentType")?;
            let count = parse_req_usize(acc, "count")?;
            let components = type_components(ty)?;
            let normalized = acc.get("normalized").and_then(Json::as_bool).unwrap_or(false);

            let sparse = if let Some(sp) = acc.get("sparse") {
                let sp_count = parse_req_usize(sp, "count")?;
                let sp_ind = sp
                    .get("indices")
                    .ok_or_else(|| GltfError::InvalidAccessor("sparse missing indices".into()))?;
                let sp_val = sp
                    .get("values")
                    .ok_or_else(|| GltfError::InvalidAccessor("sparse missing values".into()))?;
                Some(SparseAccessorInfo {
                    count: sp_count,
                    indices_buffer_view: parse_req_usize(sp_ind, "bufferView")?,
                    indices_byte_offset: parse_opt_usize(sp_ind, "byteOffset", 0)?,
                    indices_component_type: parse_req_u32(sp_ind, "componentType")?,
                    values_buffer_view: parse_req_usize(sp_val, "bufferView")?,
                    values_byte_offset: parse_opt_usize(sp_val, "byteOffset", 0)?,
                })
            } else {
                None
            };

            accessors.push(AccessorInfo {
                buffer_view,
                byte_offset,
                component_type,
                count,
                components,
                normalized,
                sparse,
            });
        }
    }

    // 3. Parse images
    let mut images = Vec::new();
    if let Some(arr) = root.get("images").and_then(Json::as_arr) {
        for img in arr {
            let mime = img.get("mimeType").and_then(Json::as_str).unwrap_or("image/png").to_string();
            let data = if let Some(bv_val) = img.get("bufferView") {
                let bv_idx = bv_val
                    .as_usize()
                    .ok_or_else(|| GltfError::InvalidAccessor("invalid image bufferView".into()))?;
                let bv = buffer_views
                    .get(bv_idx)
                    .ok_or_else(|| GltfError::InvalidAccessor("image bufferView OOB".into()))?;
                let (start, end) = bv.checked_bounds(bin_slice.len())?;
                bin_slice[start..end].to_vec()
            } else {
                Vec::new()
            };
            images.push(ParsedImage { data, mime_type: mime });
        }
    }

    // 4. Parse textures -> image index map
    let mut texture_to_image = Vec::new();
    if let Some(arr) = root.get("textures").and_then(Json::as_arr) {
        for tex in arr {
            let src = tex.get("source").and_then(Json::as_usize).map(|i| i as i32).unwrap_or(-1);
            texture_to_image.push(src);
        }
    }
    let resolve_tex = |obj: Option<&Json>| -> i32 {
        obj.and_then(|o| o.get("index"))
            .and_then(Json::as_usize)
            .and_then(|ti| texture_to_image.get(ti).copied())
            .unwrap_or(-1)
    };

    // 5. Parse complete PBR materials + KHR_texture_transform
    let mut materials = Vec::new();
    if let Some(arr) = root.get("materials").and_then(Json::as_arr) {
        for mat in arr {
            let pbr = mat.get("pbrMetallicRoughness");
            let mut base_color = [1.0f32, 1.0, 1.0, 1.0];
            if let Some(bc) = pbr.and_then(|p| p.get("baseColorFactor")).and_then(Json::as_arr) {
                for i in 0..4.min(bc.len()) {
                    base_color[i] = bc[i].as_f32().unwrap_or(1.0);
                }
            }
            let metallic = pbr.and_then(|p| p.get("metallicFactor")).and_then(Json::as_f32).unwrap_or(1.0);
            let roughness = pbr.and_then(|p| p.get("roughnessFactor")).and_then(Json::as_f32).unwrap_or(1.0);

            let mut emissive = [0.0f32, 0.0, 0.0];
            if let Some(em) = mat.get("emissiveFactor").and_then(Json::as_arr) {
                for i in 0..3.min(em.len()) {
                    emissive[i] = em[i].as_f32().unwrap_or(0.0);
                }
            }

            let mat_exts = mat.get("extensions");
            let emissive_strength = mat_exts
                .and_then(|e| e.get("KHR_materials_emissive_strength"))
                .and_then(|k| k.get("emissiveStrength"))
                .and_then(Json::as_f32)
                .filter(|v| v.is_finite() && *v >= 0.0)
                .unwrap_or(1.0);
            let ior = mat_exts
                .and_then(|e| e.get("KHR_materials_ior"))
                .and_then(|k| k.get("ior"))
                .and_then(Json::as_f32)
                .filter(|v| v.is_finite() && (*v == 0.0 || *v >= 1.0))
                .unwrap_or(1.5);
            let unlit = mat_exts
                .and_then(|e| e.get("KHR_materials_unlit"))
                .is_some();
            let cc_ext = mat_exts.and_then(|e| e.get("KHR_materials_clearcoat"));
            let clearcoat = cc_ext
                .and_then(|k| k.get("clearcoatFactor"))
                .and_then(Json::as_f32)
                .filter(|v| v.is_finite())
                .map(|v| v.clamp(0.0, 1.0))
                .unwrap_or(0.0);
            let clearcoat_roughness = cc_ext
                .and_then(|k| k.get("clearcoatRoughnessFactor"))
                .and_then(Json::as_f32)
                .filter(|v| v.is_finite())
                .map(|v| v.clamp(0.0, 1.0))
                .unwrap_or(0.0);
            let sheen_ext = mat_exts.and_then(|e| e.get("KHR_materials_sheen"));
            let sheen_color = sheen_ext
                .and_then(|k| k.get("sheenColorFactor"))
                .and_then(Json::as_arr)
                .map(|a| {
                    [
                        a.first().and_then(Json::as_f32).filter(|v| v.is_finite()).unwrap_or(0.0).clamp(0.0, 1.0),
                        a.get(1).and_then(Json::as_f32).filter(|v| v.is_finite()).unwrap_or(0.0).clamp(0.0, 1.0),
                        a.get(2).and_then(Json::as_f32).filter(|v| v.is_finite()).unwrap_or(0.0).clamp(0.0, 1.0),
                    ]
                })
                .unwrap_or([0.0, 0.0, 0.0]);
            let sheen_roughness = sheen_ext
                .and_then(|k| k.get("sheenRoughnessFactor"))
                .and_then(Json::as_f32)
                .filter(|v| v.is_finite())
                .map(|v| v.clamp(0.0, 1.0))
                .unwrap_or(0.0);
            let spec_ext = mat_exts.and_then(|e| e.get("KHR_materials_specular"));
            let specular_factor = spec_ext
                .and_then(|k| k.get("specularFactor"))
                .and_then(Json::as_f32)
                .filter(|v| v.is_finite())
                .map(|v| v.clamp(0.0, 1.0))
                .unwrap_or(1.0);
            let specular_color = spec_ext
                .and_then(|k| k.get("specularColorFactor"))
                .and_then(Json::as_arr)
                .map(|a| {
                    [
                        a.first().and_then(Json::as_f32).filter(|v| v.is_finite()).unwrap_or(1.0).max(0.0),
                        a.get(1).and_then(Json::as_f32).filter(|v| v.is_finite()).unwrap_or(1.0).max(0.0),
                        a.get(2).and_then(Json::as_f32).filter(|v| v.is_finite()).unwrap_or(1.0).max(0.0),
                    ]
                })
                .unwrap_or([1.0, 1.0, 1.0]);
            let irid_ext = mat_exts.and_then(|e| e.get("KHR_materials_iridescence"));
            let iridescence = irid_ext
                .and_then(|k| k.get("iridescenceFactor"))
                .and_then(Json::as_f32)
                .filter(|v| v.is_finite())
                .map(|v| v.clamp(0.0, 1.0))
                .unwrap_or(0.0);
            let iridescence_ior = irid_ext
                .and_then(|k| k.get("iridescenceIor"))
                .and_then(Json::as_f32)
                .filter(|v| v.is_finite())
                .map(|v| v.clamp(1.0, 3.0))
                .unwrap_or(1.3);
            let irid_tmin = irid_ext
                .and_then(|k| k.get("iridescenceThicknessMinimum"))
                .and_then(Json::as_f32)
                .filter(|v| v.is_finite())
                .unwrap_or(100.0);
            let irid_tmax = irid_ext
                .and_then(|k| k.get("iridescenceThicknessMaximum"))
                .and_then(Json::as_f32)
                .filter(|v| v.is_finite())
                .unwrap_or(400.0);
            let irid_has_tex = irid_ext.and_then(|k| k.get("iridescenceThicknessTexture")).is_some();
            let iridescence_thickness = (if irid_has_tex { 0.5 * (irid_tmin + irid_tmax) } else { irid_tmax })
                .clamp(0.0, 1200.0);
            let aniso_ext = mat_exts.and_then(|e| e.get("KHR_materials_anisotropy"));
            let anisotropy = aniso_ext
                .and_then(|k| k.get("anisotropyStrength"))
                .and_then(Json::as_f32)
                .filter(|v| v.is_finite())
                .map(|v| v.clamp(0.0, 1.0))
                .unwrap_or(0.0);
            let anisotropy_rotation = aniso_ext
                .and_then(|k| k.get("anisotropyRotation"))
                .and_then(Json::as_f32)
                .filter(|v| v.is_finite())
                .unwrap_or(0.0);
            let trans_ext = mat_exts.and_then(|e| e.get("KHR_materials_transmission"));
            let transmission = trans_ext
                .and_then(|k| k.get("transmissionFactor"))
                .and_then(Json::as_f32)
                .filter(|v| v.is_finite())
                .map(|v| v.clamp(0.0, 1.0))
                .unwrap_or(0.0);
            let vol_ext = mat_exts.and_then(|e| e.get("KHR_materials_volume"));
            let thickness_factor = vol_ext
                .and_then(|k| k.get("thicknessFactor"))
                .and_then(Json::as_f32)
                .filter(|v| v.is_finite())
                .map(|v| v.max(0.0))
                .unwrap_or(0.0);
            let attenuation_distance = vol_ext
                .and_then(|k| k.get("attenuationDistance"))
                .and_then(Json::as_f32)
                .filter(|v| v.is_finite() && *v > 0.0)
                .unwrap_or(0.0);
            let mut attenuation_color = [1.0f32; 3];
            if let Some(arr) = vol_ext
                .and_then(|k| k.get("attenuationColor"))
                .and_then(Json::as_arr)
            {
                for k in 0..3.min(arr.len()) {
                    if let Some(v) = arr[k].as_f32() {
                        attenuation_color[k] = v.clamp(0.0, 1.0);
                    }
                }
            }
            let dispersion = mat_exts
                .and_then(|e| e.get("KHR_materials_dispersion"))
                .and_then(|k| k.get("dispersion"))
                .and_then(Json::as_f32)
                .filter(|v| v.is_finite())
                .map(|v| v.clamp(0.0, 20.0))
                .unwrap_or(0.0);

            let mut alpha_mode = match mat.get("alphaMode").and_then(Json::as_str).unwrap_or("OPAQUE") {
                "MASK" => ALPHA_MASK,
                "BLEND" => ALPHA_BLEND,
                _ => ALPHA_OPAQUE,
            };
            if transmission > 0.01 && alpha_mode == ALPHA_OPAQUE {
                alpha_mode = ALPHA_BLEND;
            }
            let alpha_cutoff = mat.get("alphaCutoff").and_then(Json::as_f32).unwrap_or(0.5);
            let double_sided = mat.get("doubleSided").and_then(Json::as_bool).unwrap_or(false);

            let base_tex_obj = pbr.and_then(|p| p.get("baseColorTexture"));
            let norm_tex_obj = mat.get("normalTexture");
            let mr_tex_obj = pbr.and_then(|p| p.get("metallicRoughnessTexture"));
            let occ_obj = mat.get("occlusionTexture");
            let emis_tex_obj = mat.get("emissiveTexture");

            let occlusion_strength = occ_obj.and_then(|o| o.get("strength")).and_then(Json::as_f32).unwrap_or(1.0);
            let occlusion_tex_coord = occ_obj.and_then(|o| o.get("texCoord")).and_then(Json::as_u32).unwrap_or(0) as u8;

            // Primary UV0 KHR_texture_transform (baseColor -> normal -> metallicRoughness -> emissive)
            let mut uv_transform = parse_uv_transform(base_tex_obj);
            if !uv_transform.active {
                uv_transform = parse_uv_transform(norm_tex_obj);
            }
            if !uv_transform.active {
                uv_transform = parse_uv_transform(mr_tex_obj);
            }
            if !uv_transform.active {
                uv_transform = parse_uv_transform(emis_tex_obj);
            }
            let occlusion_uv_transform = parse_uv_transform(occ_obj);

            materials.push(ParsedMaterial {
                base_color,
                metallic,
                roughness,
                emissive,
                emissive_strength,
                ior,
                unlit,
                clearcoat,
                clearcoat_roughness,
                sheen_color,
                sheen_roughness,
                specular_factor,
                specular_color,
                iridescence,
                iridescence_ior,
                iridescence_thickness,
                anisotropy,
                anisotropy_rotation,
                transmission,
                thickness_factor,
                attenuation_distance,
                attenuation_color,
                dispersion,
                alpha_mode,
                alpha_cutoff,
                double_sided,
                occlusion_strength,
                occlusion_tex_coord,
                base_color_image: resolve_tex(base_tex_obj),
                normal_image: resolve_tex(norm_tex_obj),
                metallic_roughness_image: resolve_tex(mr_tex_obj),
                occlusion_image: resolve_tex(occ_obj),
                emissive_image: resolve_tex(emis_tex_obj),
                uv_transform,
                occlusion_uv_transform,
            });
        }
    }

    // 6. Parse meshes & primitives (with morph target descriptors, sparse accessors, U8/U16 UVs & COLOR_0)
    let mut raw_meshes: Vec<Vec<RawPrimitiveSpec>> = Vec::new();
    let mut mesh_default_weights: Vec<Vec<f32>> = Vec::new();
    let mut primitives: Vec<ParsedPrimitive> = Vec::new();
    let mut mesh_prim_ranges: Vec<(u32, u32)> = Vec::new();

    if let Some(meshes) = root.get("meshes").and_then(Json::as_arr) {
        for mesh in meshes {
            let mut weights = Vec::new();
            if let Some(w_arr) = mesh.get("weights").and_then(Json::as_arr) {
                for w in w_arr {
                    weights.push(w.as_f32().unwrap_or(0.0));
                }
            }

            let mut mesh_raw_prims = Vec::new();
            if let Some(prims) = mesh.get("primitives").and_then(Json::as_arr) {
                for prim in prims {
                    let material_index = prim
                        .get("material")
                        .and_then(Json::as_usize)
                        .map(|m| m as i32)
                        .unwrap_or(-1);

                    // Check KHR_draco_mesh_compression first
                    if let Some(draco_ext) = prim
                        .get("extensions")
                        .and_then(|e| e.get("KHR_draco_mesh_compression"))
                    {
                        if let Some(bv_val) = draco_ext.get("bufferView") {
                            let bv_idx = bv_val
                                .as_usize()
                                .ok_or_else(|| GltfError::InvalidAccessor("invalid Draco bufferView".into()))?;
                            let bv = buffer_views
                                .get(bv_idx)
                                .ok_or_else(|| GltfError::InvalidAccessor("Draco bufferView OOB".into()))?;
                            let (start, end) = bv.checked_bounds(bin_slice.len())?;
                            let compressed_bytes = bin_slice[start..end].to_vec();
                            let dattrs = draco_ext.get("attributes");
                            let attr_id = |name: &str| -> i32 {
                                dattrs.and_then(|a| a.get(name)).and_then(Json::as_i32).unwrap_or(-1)
                            };
                            mesh_raw_prims.push(RawPrimitiveSpec {
                                material_index,
                                positions: Vec::new(),
                                normals: None,
                                uv0: Vec::new(),
                                uv1: Vec::new(),
                                tangents: None,
                                colors: Vec::new(),
                                indices: Vec::new(),
                                skin_joints: Vec::new(),
                                skin_weights: Vec::new(),
                                targets: Vec::new(),
                                draco: Some(ParsedDracoInfo {
                                    compressed_bytes,
                                    attr_position: attr_id("POSITION"),
                                    attr_normal: attr_id("NORMAL"),
                                    attr_uv0: attr_id("TEXCOORD_0"),
                                    attr_uv1: attr_id("TEXCOORD_1"),
                                    attr_tangent: attr_id("TANGENT"),
                                    attr_joints: attr_id("JOINTS_0"),
                                    attr_weights: attr_id("WEIGHTS_0"),
                                }),
                            });
                            continue;
                        }
                    }

                    let Some(attrs) = prim.get("attributes") else { continue };
                    let Some(pos_idx) = attrs.get("POSITION").and_then(Json::as_usize) else { continue };
                    let positions = read_accessor_f32_flex(bin_slice, &buffer_views, &accessors, pos_idx, Some(3))?;
                    let vcount = positions.len() / 3;
                    if vcount == 0 {
                        continue;
                    }

                    let mode = prim.get("mode").and_then(Json::as_u32).unwrap_or(4);
                    let raw_indices = if let Some(idx_val) = prim.get("indices") {
                        let idx_acc = idx_val
                            .as_usize()
                            .ok_or_else(|| GltfError::InvalidAccessor("invalid primitive indices accessor".into()))?;
                        read_accessor_indices(bin_slice, &buffer_views, &accessors, idx_acc)?
                    } else {
                        (0..vcount as u32).collect()
                    };
                    let indices = convert_primitive_indices(raw_indices, mode);
                    for &vidx in &indices {
                        if (vidx as usize) >= vcount {
                            return Err(GltfError::InvalidAccessor(format!(
                                "vertex index {} out of range (vcount {})",
                                vidx, vcount
                            )));
                        }
                    }

                    let normals = if let Some(n_idx) = attrs.get("NORMAL").and_then(Json::as_usize) {
                        let n = read_accessor_f32_flex(bin_slice, &buffer_views, &accessors, n_idx, Some(3))?;
                        if n.len() != vcount * 3 {
                            return Err(GltfError::InvalidAccessor("NORMAL count mismatch".into()));
                        }
                        Some(n)
                    } else {
                        None
                    };

                    let uv0 = if let Some(uv_idx) = attrs.get("TEXCOORD_0").and_then(Json::as_usize) {
                        let u = read_accessor_f32_flex(bin_slice, &buffer_views, &accessors, uv_idx, Some(2))?;
                        if u.len() != vcount * 2 {
                            return Err(GltfError::InvalidAccessor("TEXCOORD_0 count mismatch".into()));
                        }
                        u
                    } else {
                        vec![0.0f32; vcount * 2]
                    };

                    let uv1 = if let Some(uv_idx) = attrs.get("TEXCOORD_1").and_then(Json::as_usize) {
                        let u = read_accessor_f32_flex(bin_slice, &buffer_views, &accessors, uv_idx, Some(2))?;
                        if u.len() != vcount * 2 {
                            return Err(GltfError::InvalidAccessor("TEXCOORD_1 count mismatch".into()));
                        }
                        u
                    } else {
                        uv0.clone()
                    };

                    let tangents = if let Some(t_idx) = attrs.get("TANGENT").and_then(Json::as_usize) {
                        let t = read_accessor_f32_flex(bin_slice, &buffer_views, &accessors, t_idx, Some(4))?;
                        if t.len() != vcount * 4 {
                            return Err(GltfError::InvalidAccessor("TANGENT count mismatch".into()));
                        }
                        Some(t)
                    } else {
                        None
                    };

                    // Optional COLOR_0 (VEC3 or VEC4, FLOAT / normalized U8 / normalized U16)
                    let colors = if let Some(c_idx) = attrs.get("COLOR_0").and_then(Json::as_usize) {
                        let c_acc = accessors
                            .get(c_idx)
                            .ok_or_else(|| GltfError::InvalidAccessor("COLOR_0 accessor OOB".into()))?;
                        if c_acc.components != 3 && c_acc.components != 4 {
                            return Err(GltfError::InvalidAccessor("COLOR_0 must be VEC3 or VEC4".into()));
                        }
                        let raw_c = read_accessor_f32_flex(bin_slice, &buffer_views, &accessors, c_idx, None)?;
                        if raw_c.len() != vcount * c_acc.components {
                            return Err(GltfError::InvalidAccessor("COLOR_0 count mismatch".into()));
                        }
                        if c_acc.components == 4 {
                            raw_c
                        } else {
                            let mut rgba = Vec::with_capacity(vcount * 4);
                            for rgb in raw_c.as_chunks::<3>().0 {
                                rgba.push(rgb[0]);
                                rgba.push(rgb[1]);
                                rgba.push(rgb[2]);
                                rgba.push(1.0);
                            }
                            rgba
                        }
                    } else {
                        Vec::new()
                    };

                    let (skin_joints, skin_weights) = match (
                        attrs.get("JOINTS_0").and_then(Json::as_usize),
                        attrs.get("WEIGHTS_0").and_then(Json::as_usize),
                    ) {
                        (Some(ji), Some(wi)) => {
                            let j = read_accessor_joints_u16(bin_slice, &buffer_views, &accessors, ji)?;
                            let mut w = read_accessor_f32_flex(bin_slice, &buffer_views, &accessors, wi, Some(4))?;
                            if j.len() != vcount * 4 || w.len() != vcount * 4 {
                                return Err(GltfError::InvalidAccessor("skinning attribute count mismatch".into()));
                            }
                            for chunk in w.as_chunks_mut::<4>().0 {
                                let sum = chunk[0] + chunk[1] + chunk[2] + chunk[3];
                                if sum.is_finite() && sum > 1e-6 {
                                    let inv = 1.0 / sum;
                                    chunk[0] *= inv;
                                    chunk[1] *= inv;
                                    chunk[2] *= inv;
                                    chunk[3] *= inv;
                                } else {
                                    chunk[0] = 1.0;
                                    chunk[1] = 0.0;
                                    chunk[2] = 0.0;
                                    chunk[3] = 0.0;
                                }
                            }
                            (j, w)
                        }
                        _ => (Vec::new(), Vec::new()),
                    };

                    // Parse morph targets (POSITION, NORMAL, TANGENT VEC3 deltas — sparse supported!)
                    let mut targets = Vec::new();
                    if let Some(t_arr) = prim.get("targets").and_then(Json::as_arr) {
                        for tgt in t_arr {
                            let dp = if let Some(pi) = tgt.get("POSITION").and_then(Json::as_usize) {
                                let v = read_accessor_f32_flex(bin_slice, &buffer_views, &accessors, pi, Some(3))?;
                                if v.len() != vcount * 3 {
                                    return Err(GltfError::InvalidAccessor("morph target POSITION count mismatch".into()));
                                }
                                Some(v)
                            } else {
                                None
                            };
                            let dn = if let Some(ni) = tgt.get("NORMAL").and_then(Json::as_usize) {
                                let v = read_accessor_f32_flex(bin_slice, &buffer_views, &accessors, ni, Some(3))?;
                                if v.len() != vcount * 3 {
                                    return Err(GltfError::InvalidAccessor("morph target NORMAL count mismatch".into()));
                                }
                                Some(v)
                            } else {
                                None
                            };
                            let dt = if let Some(ti) = tgt.get("TANGENT").and_then(Json::as_usize) {
                                let v = read_accessor_f32_flex(bin_slice, &buffer_views, &accessors, ti, Some(3))?;
                                if v.len() != vcount * 3 {
                                    return Err(GltfError::InvalidAccessor("morph target TANGENT count mismatch".into()));
                                }
                                Some(v)
                            } else {
                                None
                            };
                            targets.push(MorphTargetDelta {
                                position: dp,
                                normal: dn,
                                tangent: dt,
                            });
                        }
                    }

                    mesh_raw_prims.push(RawPrimitiveSpec {
                        material_index,
                        positions,
                        normals,
                        uv0,
                        uv1,
                        tangents,
                        colors,
                        indices,
                        skin_joints,
                        skin_weights,
                        targets,
                        draco: None,
                    });
                }
            }

            let start = primitives.len() as u32;
            for raw in &mesh_raw_prims {
                primitives.push(finalize_primitive(raw, &weights, &materials)?);
            }
            let count = (primitives.len() as u32) - start;
            mesh_prim_ranges.push((start, count));
            mesh_default_weights.push(weights);
            raw_meshes.push(mesh_raw_prims);
        }
    }

    // 6.5. Parse KHR_lights_punctual top-level light definitions
    let mut lights = Vec::new();
    if let Some(light_arr) = root
        .get("extensions")
        .and_then(|e| e.get("KHR_lights_punctual"))
        .and_then(|k| k.get("lights"))
        .and_then(Json::as_arr)
    {
        for lobj in light_arr {
            let kind = match lobj.get("type").and_then(Json::as_str).unwrap_or("point") {
                "directional" => LIGHT_DIRECTIONAL,
                "spot" => LIGHT_SPOT,
                _ => LIGHT_POINT,
            };
            let mut color = [1.0f32; 3];
            if let Some(carr) = lobj.get("color").and_then(Json::as_arr) {
                for k in 0..3.min(carr.len()) {
                    if let Some(v) = carr[k].as_f32() {
                        color[k] = v.clamp(0.0, 1.0);
                    }
                }
            }
            let intensity = lobj
                .get("intensity")
                .and_then(Json::as_f32)
                .map(|v| v.max(0.0))
                .unwrap_or(1.0);
            let range = lobj
                .get("range")
                .and_then(Json::as_f32)
                .map(|v| if v > 0.0 { v } else { 0.0 })
                .unwrap_or(0.0);
            let spot = lobj.get("spot");
            let inner_cone_angle = spot
                .and_then(|s| s.get("innerConeAngle"))
                .and_then(Json::as_f32)
                .unwrap_or(0.0)
                .clamp(0.0, core::f32::consts::FRAC_PI_2 - 1e-3);
            let outer_cone_angle = spot
                .and_then(|s| s.get("outerConeAngle"))
                .and_then(Json::as_f32)
                .unwrap_or(core::f32::consts::FRAC_PI_4)
                .clamp(inner_cone_angle + 1e-4, core::f32::consts::FRAC_PI_2);
            lights.push(ParsedLight {
                kind,
                color,
                intensity,
                range,
                inner_cone_angle,
                outer_cone_angle,
            });
        }
    }

    // 6b. Parse standard glTF 2.0 cameras (perspective & orthographic)
    let mut cameras = Vec::new();
    if let Some(cam_arr) = root.get("cameras").and_then(Json::as_arr) {
        for (ci, cobj) in cam_arr.iter().enumerate() {
            let name = cobj
                .get("name")
                .and_then(Json::as_str)
                .filter(|s| !s.is_empty())
                .map(String::from)
                .unwrap_or_else(|| format!("camera_{ci}"));
            let is_ortho = cobj.get("type").and_then(Json::as_str) == Some("orthographic");
            if is_ortho {
                let o = cobj.get("orthographic");
                let xmag = o
                    .and_then(|v| v.get("xmag"))
                    .and_then(Json::as_f32)
                    .filter(|&x| x > 1e-4)
                    .unwrap_or(1.0);
                let ymag = o
                    .and_then(|v| v.get("ymag"))
                    .and_then(Json::as_f32)
                    .filter(|&y| y > 1e-4)
                    .unwrap_or(1.0);
                let znear = o
                    .and_then(|v| v.get("znear"))
                    .and_then(Json::as_f32)
                    .unwrap_or(0.01);
                let zfar = o
                    .and_then(|v| v.get("zfar"))
                    .and_then(Json::as_f32)
                    .filter(|&z| z > znear + 1e-4)
                    .unwrap_or(znear + 500.0);
                cameras.push(ParsedCamera {
                    name,
                    kind: CAMERA_ORTHOGRAPHIC,
                    yfov: ymag,
                    aspect_or_xmag: xmag,
                    znear,
                    zfar,
                });
            } else {
                let p = cobj.get("perspective");
                let yfov = p
                    .and_then(|v| v.get("yfov"))
                    .and_then(Json::as_f32)
                    .unwrap_or(core::f32::consts::FRAC_PI_4)
                    .clamp(0.01, core::f32::consts::PI - 0.01);
                let aspect = p
                    .and_then(|v| v.get("aspectRatio"))
                    .and_then(Json::as_f32)
                    .filter(|&a| a > 1e-4)
                    .unwrap_or(0.0);
                let znear = p
                    .and_then(|v| v.get("znear"))
                    .and_then(Json::as_f32)
                    .map(|z| z.max(1e-4))
                    .unwrap_or(0.05);
                let zfar = p
                    .and_then(|v| v.get("zfar"))
                    .and_then(Json::as_f32)
                    .filter(|&z| z > znear + 1e-4)
                    .unwrap_or(0.0);
                cameras.push(ParsedCamera {
                    name,
                    kind: CAMERA_PERSPECTIVE,
                    yfov,
                    aspect_or_xmag: aspect,
                    znear,
                    zfar,
                });
            }
        }
    }

    // 7. Parse node hierarchy (strict cycle detection + per-node morph weights + world determinant)
    let mut nodes = Vec::new();
    if let Some(node_arr) = root.get("nodes").and_then(Json::as_arr) {
        let n_len = node_arr.len();
        let mut parents = vec![-1i32; n_len];
        let mut children_lists: Vec<Vec<usize>> = vec![Vec::new(); n_len];

        for (i, n) in node_arr.iter().enumerate() {
            if let Some(children) = n.get("children").and_then(Json::as_arr) {
                for ch in children {
                    let Some(c_idx) = ch.as_usize() else {
                        return Err(GltfError::InvalidJson("invalid child node index".into()));
                    };
                    if c_idx >= n_len {
                        return Err(GltfError::InvalidJson("child node index out of range".into()));
                    }
                    if c_idx == i {
                        return Err(GltfError::CyclicNodeGraph);
                    }
                    children_lists[i].push(c_idx);
                    parents[c_idx] = i as i32;
                }
            }
        }
        detect_node_cycles(&children_lists)?;

        let mut local_dets = vec![1.0f32; n_len];
        let mut deferred_instances: Vec<ParsedNode> = Vec::new();

        for (i, n) in node_arr.iter().enumerate() {
            let (translation, rotation, scale, local_det) =
                if let Some(mat_arr) = n.get("matrix").and_then(Json::as_arr) {
                    if mat_arr.len() < 16 {
                        return Err(GltfError::InvalidJson("node matrix must have 16 elements".into()));
                    }
                    let mut m = [0.0f32; 16];
                    for k in 0..16 {
                        m[k] = mat_arr[k]
                            .as_f32()
                            .ok_or_else(|| GltfError::InvalidJson("non-finite node matrix element".into()))?;
                    }
                    let mat = Mat4(m);
                    let det = mat.determinant3x3();
                    let (p, r, s) = mat.decompose_trs();
                    ([p.x, p.y, p.z], [r.x, r.y, r.z, r.w], [s.x, s.y, s.z], det)
                } else {
                    let mut t = [0.0f32; 3];
                    if let Some(arr) = n.get("translation").and_then(Json::as_arr) {
                        for k in 0..3.min(arr.len()) {
                            t[k] = arr[k].as_f32().unwrap_or(0.0);
                        }
                    }
                    let mut r = [0.0f32, 0.0, 0.0, 1.0];
                    if let Some(arr) = n.get("rotation").and_then(Json::as_arr) {
                        for k in 0..4.min(arr.len()) {
                            r[k] = arr[k].as_f32().unwrap_or(r[k]);
                        }
                    }
                    let mut s = [1.0f32; 3];
                    if let Some(arr) = n.get("scale").and_then(Json::as_arr) {
                        for k in 0..3.min(arr.len()) {
                            s[k] = arr[k].as_f32().unwrap_or(1.0);
                        }
                    }
                    (t, r, s, s[0] * s[1] * s[2])
                };
            local_dets[i] = local_det;

            let (primitive_start, primitive_count) = if let Some(mi) = n.get("mesh").and_then(Json::as_usize) {
                if let Some(raw_list) = raw_meshes.get(mi) {
                    if let Some(nw_arr) = n.get("weights").and_then(Json::as_arr) {
                        let node_weights: Vec<f32> =
                            nw_arr.iter().map(|w| w.as_f32().unwrap_or(0.0)).collect();
                        if node_weights != mesh_default_weights[mi] {
                            let start = primitives.len() as u32;
                            for raw in raw_list {
                                primitives.push(finalize_primitive(raw, &node_weights, &materials)?);
                            }
                            let count = (primitives.len() as u32) - start;
                            (start, count)
                        } else {
                            mesh_prim_ranges[mi]
                        }
                    } else {
                        mesh_prim_ranges[mi]
                    }
                } else {
                    (0, 0)
                }
            } else {
                (0, 0)
            };

            let skin_index = n.get("skin").and_then(Json::as_i32).unwrap_or(-1);
            let light_index = n
                .get("extensions")
                .and_then(|e| e.get("KHR_lights_punctual"))
                .and_then(|k| k.get("light"))
                .and_then(Json::as_i32)
                .filter(|&idx| idx >= 0 && (idx as usize) < lights.len())
                .unwrap_or(-1);
            let camera_index = n
                .get("camera")
                .and_then(Json::as_i32)
                .filter(|&idx| idx >= 0 && (idx as usize) < cameras.len())
                .unwrap_or(-1);

            // EXT_mesh_gpu_instancing: preserve node `i` as group parent (protecting animation/skin/child indices)
            // and append N child ParsedNodes sharing the exact same primitive range for single-draw-call GPU instancing.
            let mut node_prim_start = primitive_start;
            let mut node_prim_count = primitive_count;
            if primitive_count > 0 {
                if let Some(inst_attrs) = n
                    .get("extensions")
                    .and_then(|e| e.get("EXT_mesh_gpu_instancing"))
                    .and_then(|k| k.get("attributes"))
                {
                    let inst_t = match inst_attrs.get("TRANSLATION").and_then(Json::as_usize) {
                        Some(ai) => Some(read_accessor_f32_flex(bin_slice, &buffer_views, &accessors, ai, Some(3))?),
                        None => None,
                    };
                    let inst_r = match inst_attrs.get("ROTATION").and_then(Json::as_usize) {
                        Some(ai) => Some(read_accessor_f32_flex(bin_slice, &buffer_views, &accessors, ai, Some(4))?),
                        None => None,
                    };
                    let inst_s = match inst_attrs.get("SCALE").and_then(Json::as_usize) {
                        Some(ai) => Some(read_accessor_f32_flex(bin_slice, &buffer_views, &accessors, ai, Some(3))?),
                        None => None,
                    };
                    let mut count: Option<usize> = None;
                    for c in [
                        inst_t.as_ref().map(|v| v.len() / 3),
                        inst_r.as_ref().map(|v| v.len() / 4),
                        inst_s.as_ref().map(|v| v.len() / 3),
                    ]
                    .into_iter()
                    .flatten()
                    {
                        if let Some(prev) = count {
                            if prev != c {
                                return Err(GltfError::InvalidAccessor(
                                    "EXT_mesh_gpu_instancing attribute count mismatch".into(),
                                ));
                            }
                        } else {
                            count = Some(c);
                        }
                    }
                    let inst_count = count.unwrap_or(0);
                    if inst_count > 250_000 {
                        return Err(GltfError::InvalidAccessor(
                            "EXT_mesh_gpu_instancing instance count exceeds 250000".into(),
                        ));
                    }
                    if inst_count > 0 {
                        node_prim_start = 0;
                        node_prim_count = 0;
                        deferred_instances.reserve(inst_count);
                        for k in 0..inst_count {
                            let it = match &inst_t {
                                Some(v) => [v[k * 3], v[k * 3 + 1], v[k * 3 + 2]],
                                None => [0.0, 0.0, 0.0],
                            };
                            let ir = match &inst_r {
                                Some(v) => {
                                    let (qx, qy, qz, qw) = (v[k * 4], v[k * 4 + 1], v[k * 4 + 2], v[k * 4 + 3]);
                                    let len_sq = qx * qx + qy * qy + qz * qz + qw * qw;
                                    if len_sq.is_finite() && len_sq > 1e-12 {
                                        let inv = 1.0 / len_sq.sqrt();
                                        [qx * inv, qy * inv, qz * inv, qw * inv]
                                    } else {
                                        [0.0, 0.0, 0.0, 1.0]
                                    }
                                }
                                None => [0.0, 0.0, 0.0, 1.0],
                            };
                            let is = match &inst_s {
                                Some(v) => [v[k * 3], v[k * 3 + 1], v[k * 3 + 2]],
                                None => [1.0, 1.0, 1.0],
                            };
                            let idet = is[0] * is[1] * is[2];
                            deferred_instances.push(ParsedNode {
                                parent: i as i32,
                                primitive_start,
                                primitive_count,
                                skin_index,
                                light_index: -1,
                                camera_index: -1,
                                translation: it,
                                rotation: ir,
                                scale: is,
                                world_determinant: idet,
                                negative_scale: idet < 0.0,
                            });
                        }
                    }
                }
            }

            nodes.push(ParsedNode {
                parent: parents[i],
                primitive_start: node_prim_start,
                primitive_count: node_prim_count,
                skin_index: if node_prim_count > 0 { skin_index } else { -1 },
                light_index,
                camera_index,
                translation,
                rotation,
                scale,
                world_determinant: local_det,
                negative_scale: local_det < 0.0,
            });
        }

        // Propagate exact accumulated world 3x3 determinant through acyclic node graph
        for i in 0..n_len {
            let mut det = local_dets[i];
            let mut cur = parents[i];
            let mut steps = 0usize;
            while cur >= 0 && (cur as usize) < n_len && steps <= n_len {
                det *= local_dets[cur as usize];
                cur = parents[cur as usize];
                steps += 1;
            }
            nodes[i].world_determinant = det;
            nodes[i].negative_scale = det < 0.0;
        }

        // Append GPU instances after parent world determinants are finalized
        for mut inst in deferred_instances {
            let parent_det = nodes[inst.parent as usize].world_determinant;
            inst.world_determinant *= parent_det;
            inst.negative_scale = inst.world_determinant < 0.0;
            nodes.push(inst);
        }
    }

    // 8. Parse keyframe animations
    let mut animations = Vec::new();
    if let Some(anim_arr) = root.get("animations").and_then(Json::as_arr) {
        for (ai, anim) in anim_arr.iter().enumerate() {
            let name = anim
                .get("name")
                .and_then(Json::as_str)
                .map(String::from)
                .unwrap_or_else(|| format!("Clip_{}", ai));

            let samplers = anim.get("samplers").and_then(Json::as_arr).unwrap_or(&[]);
            let channels_json = anim.get("channels").and_then(Json::as_arr).unwrap_or(&[]);
            let mut channels = Vec::new();
            let mut duration = 0.0f32;

            for ch in channels_json {
                let Some(target) = ch.get("target") else { continue };
                let Some(node_idx) = target.get("node").and_then(Json::as_u32) else { continue };
                let Some(path_str) = target.get("path").and_then(Json::as_str) else { continue };
                let path = match path_str {
                    "translation" => AnimPath::Translation,
                    "rotation" => AnimPath::Rotation,
                    "scale" => AnimPath::Scale,
                    _ => continue,
                };
                let Some(samp_idx) = ch.get("sampler").and_then(Json::as_usize) else { continue };
                let Some(samp) = samplers.get(samp_idx) else { continue };
                let Some(in_acc) = samp.get("input").and_then(Json::as_usize) else { continue };
                let Some(out_acc) = samp.get("output").and_then(Json::as_usize) else { continue };

                let interp = match samp.get("interpolation").and_then(Json::as_str).unwrap_or("LINEAR") {
                    "STEP" => AnimInterp::Step,
                    "CUBICSPLINE" => AnimInterp::CubicSpline,
                    _ => AnimInterp::Linear,
                };

                let times = read_accessor_f32_flex(bin_slice, &buffer_views, &accessors, in_acc, Some(1))?;
                let values = read_accessor_f32_flex(bin_slice, &buffer_views, &accessors, out_acc, None)?;
                if let Some(&last_t) = times.last() {
                    if last_t.is_finite() && last_t > duration {
                        duration = last_t;
                    }
                }
                channels.push(AnimationChannel {
                    target_node: node_idx,
                    path,
                    interp,
                    times,
                    values,
                });
            }

            animations.push(AnimationClip { name, duration, channels });
        }
    }

    // 9. Parse skeletal skins
    let mut skins = Vec::new();
    if let Some(skin_arr) = root.get("skins").and_then(Json::as_arr) {
        for sk in skin_arr {
            let mut joints = Vec::new();
            if let Some(j_arr) = sk.get("joints").and_then(Json::as_arr) {
                for j in j_arr {
                    if let Some(idx) = j.as_u32() {
                        joints.push(idx);
                    }
                }
            }
            let inverse_bind_matrices = if let Some(ibm_acc) = sk.get("inverseBindMatrices").and_then(Json::as_usize) {
                read_accessor_f32_flex(bin_slice, &buffer_views, &accessors, ibm_acc, Some(16))?
            } else {
                let mut idents = Vec::with_capacity(joints.len() * 16);
                for _ in 0..joints.len() {
                    idents.extend_from_slice(&Mat4::IDENTITY.0);
                }
                idents
            };
            skins.push(ParsedSkin { joints, inverse_bind_matrices });
        }
    }

    Ok(ParsedGlb {
        primitives,
        materials,
        images,
        nodes,
        animations,
        skins,
        lights,
        cameras,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use core::f32::consts::FRAC_PI_2;

    fn build_test_glb(json_str: &str, bin: &[u8]) -> Vec<u8> {
        let mut json_bytes = json_str.as_bytes().to_vec();
        while !json_bytes.len().is_multiple_of(4) {
            json_bytes.push(b' ');
        }
        let mut bin_bytes = bin.to_vec();
        while !bin_bytes.len().is_multiple_of(4) {
            bin_bytes.push(0);
        }
        let total_len =
            12 + 8 + json_bytes.len() + if bin_bytes.is_empty() { 0 } else { 8 + bin_bytes.len() };
        let mut out = Vec::with_capacity(total_len);
        out.extend_from_slice(&0x4654_6C67u32.to_le_bytes());
        out.extend_from_slice(&2u32.to_le_bytes());
        out.extend_from_slice(&(total_len as u32).to_le_bytes());
        out.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
        out.extend_from_slice(&0x4E4F_534Au32.to_le_bytes());
        out.extend_from_slice(&json_bytes);
        if !bin_bytes.is_empty() {
            out.extend_from_slice(&(bin_bytes.len() as u32).to_le_bytes());
            out.extend_from_slice(&0x004E_4942u32.to_le_bytes());
            out.extend_from_slice(&bin_bytes);
        }
        out
    }

    fn push_f32s(bin: &mut Vec<u8>, vals: &[f32]) -> (usize, usize) {
        while !bin.len().is_multiple_of(4) {
            bin.push(0);
        }
        let off = bin.len();
        for &v in vals {
            bin.extend_from_slice(&v.to_le_bytes());
        }
        (off, bin.len() - off)
    }

    fn push_u16s(bin: &mut Vec<u8>, vals: &[u16]) -> (usize, usize) {
        while !bin.len().is_multiple_of(4) {
            bin.push(0);
        }
        let off = bin.len();
        for &v in vals {
            bin.extend_from_slice(&v.to_le_bytes());
        }
        (off, bin.len() - off)
    }

    #[test]
    fn rejects_invalid_header() {
        assert_eq!(parse_glb(&[0, 1, 2]).unwrap_err(), GltfError::TooShort);
        assert_eq!(parse_glb(&[0u8; 20]).unwrap_err(), GltfError::InvalidMagic);
    }

    #[test]
    fn parses_indexed_mesh_56byte_vertices_pbr_material_and_hierarchy() {
        let mut bin = Vec::new();
        let positions: [f32; 9] = [0.0, 0.0, 0.0, 2.0, 0.0, 0.0, 0.0, 2.0, 0.0];
        for f in positions {
            bin.extend_from_slice(&f.to_le_bytes());
        }
        let indices_offset = bin.len();
        for idx in [0u16, 1, 2] {
            bin.extend_from_slice(&idx.to_le_bytes());
        }
        while !bin.len().is_multiple_of(4) {
            bin.push(0);
        }
        let img_offset = bin.len();
        let fake_png = [0x89u8, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        bin.extend_from_slice(&fake_png);

        let json = format!(
            r#"{{
            "asset": {{ "version": "2.0" }},
            "scenes": [{{ "nodes": [0] }}],
            "nodes": [
                {{ "translation": [1.0, 2.0, 3.0], "children": [1] }},
                {{ "mesh": 0, "scale": [2.0, 2.0, 2.0] }}
            ],
            "materials": [{{
                "alphaMode": "MASK",
                "alphaCutoff": 0.42,
                "doubleSided": true,
                "pbrMetallicRoughness": {{
                    "baseColorFactor": [0.8, 0.4, 0.2, 1.0],
                    "metallicFactor": 0.9,
                    "roughnessFactor": 0.25,
                    "baseColorTexture": {{ "index": 0 }}
                }},
                "occlusionTexture": {{ "index": 0, "texCoord": 1, "strength": 0.85 }},
                "emissiveFactor": [0.1, 0.0, 0.0]
            }}],
            "textures": [{{ "source": 0 }}],
            "images": [{{ "bufferView": 2, "mimeType": "image/png" }}],
            "meshes": [{{
                "primitives": [{{
                    "attributes": {{ "POSITION": 0 }},
                    "indices": 1,
                    "material": 0
                }}]
            }}],
            "buffers": [{{ "byteLength": {} }}],
            "bufferViews": [
                {{ "buffer": 0, "byteOffset": 0, "byteLength": 36 }},
                {{ "buffer": 0, "byteOffset": {}, "byteLength": 6 }},
                {{ "buffer": 0, "byteOffset": {}, "byteLength": 8 }}
            ],
            "accessors": [
                {{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }},
                {{ "bufferView": 1, "componentType": 5123, "count": 3, "type": "SCALAR" }}
            ]
        }}"#,
            bin.len(),
            indices_offset,
            img_offset
        );

        let glb = build_test_glb(&json, &bin);
        let parsed = parse_glb(&glb).expect("GLB should parse");

        assert_eq!(parsed.primitives.len(), 1);
        let prim = &parsed.primitives[0];
        assert_eq!(prim.vertices.len(), 3 * 14);
        assert_eq!(prim.indices, vec![0, 1, 2]);
        assert_eq!(parsed.materials[0].alpha_mode, ALPHA_MASK);
        assert!((parsed.materials[0].alpha_cutoff - 0.42).abs() < 1e-4);
        assert!(parsed.materials[0].double_sided);
        assert_eq!(parsed.materials[0].occlusion_tex_coord, 1);
    }

    #[test]
    fn negative_scale_test_tracks_exact_world_determinant_and_winding_parity() {
        let mut bin = Vec::new();
        let (p_off, p_len) = push_f32s(&mut bin, &[0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0]);
        let json = format!(
            r#"{{
            "asset": {{ "version": "2.0" }},
            "nodes": [
                {{ "mesh": 0, "scale": [1, 1, 1] }},
                {{ "mesh": 0, "scale": [-1, 1, 1] }},
                {{ "mesh": 0, "scale": [-1, -1, 1] }},
                {{ "mesh": 0, "scale": [-1, -1, -1] }},
                {{ "scale": [-2, 1, 1], "children": [5, 6] }},
                {{ "mesh": 0, "scale": [1, 1, 1] }},
                {{ "mesh": 0, "scale": [1, -1, 1] }}
            ],
            "meshes": [{{ "primitives": [{{ "attributes": {{ "POSITION": 0 }} }}] }}],
            "buffers": [{{ "byteLength": {} }}],
            "bufferViews": [{{ "buffer": 0, "byteOffset": {}, "byteLength": {} }}],
            "accessors": [{{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }}]
        }}"#,
            bin.len(),
            p_off,
            p_len
        );

        let parsed = parse_glb(&build_test_glb(&json, &bin)).expect("NegativeScaleTest GLB must parse");
        assert!(!parsed.nodes[0].negative_scale); // +1
        assert!(parsed.nodes[1].negative_scale); // -1
        assert!(!parsed.nodes[2].negative_scale); // +1
        assert!(parsed.nodes[3].negative_scale); // -1
        assert!(parsed.nodes[4].negative_scale); // parent -2
        assert!(parsed.nodes[5].negative_scale); // child inherits -2
        assert!(!parsed.nodes[6].negative_scale); // child cancels (-2)*(-1)=+2
        assert!((parsed.nodes[5].world_determinant - (-2.0)).abs() < 1e-4);
        assert!((parsed.nodes[6].world_determinant - 2.0).abs() < 1e-4);

        let mut idx = vec![0u32, 1, 2, 3, 4, 5];
        flip_triangle_winding(&mut idx);
        assert_eq!(idx, vec![0, 2, 1, 3, 5, 4]);
    }

    #[test]
    fn sparse_accessor_with_and_without_base_buffer_view_and_oob_rejection() {
        // Case 1: Base bufferView present + sparse U16 indices overriding vertices 1 and 3
        let mut bin = Vec::new();
        let (base_off, base_len) = push_f32s(
            &mut bin,
            &[
                0.0, 0.0, 0.0,
                1.0, 0.0, 0.0,
                0.0, 1.0, 0.0,
                1.0, 1.0, 0.0,
            ],
        );
        let (sp_idx_off, sp_idx_len) = push_u16s(&mut bin, &[1, 3]);
        let (sp_val_off, sp_val_len) = push_f32s(&mut bin, &[1.0, 0.0, 5.0, 1.0, 1.0, 7.0]);
        let (ind_off, ind_len) = push_u16s(&mut bin, &[0, 1, 2, 1, 3, 2]);

        let json_with_base = format!(
            r#"{{
            "asset": {{ "version": "2.0" }},
            "meshes": [{{ "primitives": [{{ "attributes": {{ "POSITION": 0 }}, "indices": 1 }}] }}],
            "buffers": [{{ "byteLength": {} }}],
            "bufferViews": [
                {{ "buffer": 0, "byteOffset": {}, "byteLength": {} }},
                {{ "buffer": 0, "byteOffset": {}, "byteLength": {} }},
                {{ "buffer": 0, "byteOffset": {}, "byteLength": {} }},
                {{ "buffer": 0, "byteOffset": {}, "byteLength": {} }}
            ],
            "accessors": [
                {{
                    "bufferView": 0,
                    "componentType": 5126,
                    "count": 4,
                    "type": "VEC3",
                    "sparse": {{
                        "count": 2,
                        "indices": {{ "bufferView": 1, "componentType": 5123 }},
                        "values": {{ "bufferView": 2 }}
                    }}
                }},
                {{ "bufferView": 3, "componentType": 5123, "count": 6, "type": "SCALAR" }}
            ]
        }}"#,
            bin.len(),
            base_off, base_len,
            sp_idx_off, sp_idx_len,
            sp_val_off, sp_val_len,
            ind_off, ind_len
        );

        let parsed = parse_glb(&build_test_glb(&json_with_base, &bin)).expect("sparse with base must parse");
        let v = &parsed.primitives[0].vertices;
        // Vertex 0 untouched (0,0,0), Vertex 1 patched (1,0,5), Vertex 2 untouched (0,1,0), Vertex 3 patched (1,1,7)
        assert!((v[0] - 0.0).abs() < 1e-5 && (v[2] - 0.0).abs() < 1e-5);
        assert!((v[14 + 2] - 5.0).abs() < 1e-5);
        assert!((v[2 * 14 + 1] - 1.0).abs() < 1e-5);
        assert!((v[3 * 14 + 2] - 7.0).abs() < 1e-5);

        // Case 2: Omitted base bufferView (zero-filled base patched with sparse U8 indices!)
        let mut bin2 = Vec::new();
        let u8_idx_off = bin2.len();
        bin2.extend_from_slice(&[1u8, 2u8]); // vertex 0 stays [0,0,0], vertex 1 & 2 overridden
        let u8_idx_len = 2;
        let (v2_off, v2_len) = push_f32s(&mut bin2, &[3.0, 0.0, 0.0, 0.0, 4.0, 0.0]);
        let json_no_base = format!(
            r#"{{
            "asset": {{ "version": "2.0" }},
            "meshes": [{{ "primitives": [{{ "attributes": {{ "POSITION": 0 }} }}] }}],
            "buffers": [{{ "byteLength": {} }}],
            "bufferViews": [
                {{ "buffer": 0, "byteOffset": {}, "byteLength": {} }},
                {{ "buffer": 0, "byteOffset": {}, "byteLength": {} }}
            ],
            "accessors": [{{
                "componentType": 5126,
                "count": 3,
                "type": "VEC3",
                "sparse": {{
                    "count": 2,
                    "indices": {{ "bufferView": 0, "componentType": 5121 }},
                    "values": {{ "bufferView": 1 }}
                }}
            }}]
        }}"#,
            bin2.len(),
            u8_idx_off, u8_idx_len,
            v2_off, v2_len
        );
        let parsed2 = parse_glb(&build_test_glb(&json_no_base, &bin2)).expect("sparse without base must parse");
        let v2 = &parsed2.primitives[0].vertices;
        assert!((v2[0] - 0.0).abs() < 1e-5 && (v2[1] - 0.0).abs() < 1e-5 && (v2[2] - 0.0).abs() < 1e-5);
        assert!((v2[14] - 3.0).abs() < 1e-5);
        assert!((v2[28 + 1] - 4.0).abs() < 1e-5);

        // Case 3: Out-of-range sparse index (>= accessor.count) MUST return Err, never panic!
        let mut bin_oob = Vec::new();
        let (oob_idx_off, oob_idx_len) = push_u16s(&mut bin_oob, &[99]);
        let (oob_val_off, oob_val_len) = push_f32s(&mut bin_oob, &[1.0, 2.0, 3.0]);
        let json_oob = format!(
            r#"{{
            "asset": {{ "version": "2.0" }},
            "meshes": [{{ "primitives": [{{ "attributes": {{ "POSITION": 0 }} }}] }}],
            "buffers": [{{ "byteLength": {} }}],
            "bufferViews": [
                {{ "buffer": 0, "byteOffset": {}, "byteLength": {} }},
                {{ "buffer": 0, "byteOffset": {}, "byteLength": {} }}
            ],
            "accessors": [{{
                "componentType": 5126,
                "count": 3,
                "type": "VEC3",
                "sparse": {{
                    "count": 1,
                    "indices": {{ "bufferView": 0, "componentType": 5123 }},
                    "values": {{ "bufferView": 1 }}
                }}
            }}]
        }}"#,
            bin_oob.len(),
            oob_idx_off, oob_idx_len,
            oob_val_off, oob_val_len
        );
        assert!(matches!(parse_glb(&build_test_glb(&json_oob, &bin_oob)), Err(GltfError::InvalidAccessor(_))));
    }

    #[test]
    fn normal_tangent_mirror_preserves_handedness_and_generates_unit_mikkt_tangents() {
        // 1. Explicit TANGENT VEC4 with mirrored handedness w = -1.0 is faithfully preserved
        let mut bin = Vec::new();
        let (p_off, p_len) = push_f32s(&mut bin, &[0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0]);
        let (n_off, n_len) = push_f32s(&mut bin, &[0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0]);
        let (t_off, t_len) = push_f32s(&mut bin, &[1.0, 0.0, 0.0, -1.0, 1.0, 0.0, 0.0, -1.0, 1.0, 0.0, 0.0, -1.0]);
        let json_explicit = format!(
            r#"{{
            "asset": {{ "version": "2.0" }},
            "meshes": [{{ "primitives": [{{ "attributes": {{ "POSITION": 0, "NORMAL": 1, "TANGENT": 2 }} }}] }}],
            "buffers": [{{ "byteLength": {} }}],
            "bufferViews": [
                {{ "buffer": 0, "byteOffset": {}, "byteLength": {} }},
                {{ "buffer": 0, "byteOffset": {}, "byteLength": {} }},
                {{ "buffer": 0, "byteOffset": {}, "byteLength": {} }}
            ],
            "accessors": [
                {{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }},
                {{ "bufferView": 1, "componentType": 5126, "count": 3, "type": "VEC3" }},
                {{ "bufferView": 2, "componentType": 5126, "count": 3, "type": "VEC4" }}
            ]
        }}"#,
            bin.len(), p_off, p_len, n_off, n_len, t_off, t_len
        );
        let p_exp = parse_glb(&build_test_glb(&json_explicit, &bin)).unwrap();
        for v in 0..3 {
            let o = v * 14;
            assert!((p_exp.primitives[0].vertices[o + 10] - 1.0).abs() < 1e-5);
            assert!((p_exp.primitives[0].vertices[o + 13] - (-1.0)).abs() < 1e-5);
        }

        // 2. Absent TANGENT with mirrored UV0 (du1 = -1, dv2 = +1 -> handedness w = -1.0)
        let mut bin_mir = Vec::new();
        let (pm_off, pm_len) = push_f32s(&mut bin_mir, &[0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0]);
        let (uvm_off, uvm_len) = push_f32s(&mut bin_mir, &[1.0, 0.0, 0.0, 0.0, 1.0, 1.0]);
        let json_mir = format!(
            r#"{{
            "asset": {{ "version": "2.0" }},
            "meshes": [{{ "primitives": [{{ "attributes": {{ "POSITION": 0, "TEXCOORD_0": 1 }} }}] }}],
            "buffers": [{{ "byteLength": {} }}],
            "bufferViews": [
                {{ "buffer": 0, "byteOffset": {}, "byteLength": {} }},
                {{ "buffer": 0, "byteOffset": {}, "byteLength": {} }}
            ],
            "accessors": [
                {{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }},
                {{ "bufferView": 1, "componentType": 5126, "count": 3, "type": "VEC2" }}
            ]
        }}"#,
            bin_mir.len(), pm_off, pm_len, uvm_off, uvm_len
        );
        let p_mir = parse_glb(&build_test_glb(&json_mir, &bin_mir)).unwrap();
        for v in 0..3 {
            let o = v * 14;
            let tx = p_mir.primitives[0].vertices[o + 10];
            let ty = p_mir.primitives[0].vertices[o + 11];
            let tz = p_mir.primitives[0].vertices[o + 12];
            let tw = p_mir.primitives[0].vertices[o + 13];
            assert!((tx - (-1.0)).abs() < 1e-4, "expected T.x = -1 for mirrored U, got {}", tx);
            assert!((ty * ty + tz * tz + tx * tx - 1.0).abs() < 1e-4);
            assert!((tw - (-1.0)).abs() < 1e-4, "expected handedness w = -1 for mirrored UV, got {}", tw);
        }

        // 3. Absent TANGENT + absent UV0: guaranteed unit-length finite orthonormal fallback (0 NaN!)
        let mut bin_nouv = Vec::new();
        let (pn_off, pn_len) = push_f32s(&mut bin_nouv, &[0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0]);
        let json_nouv = format!(
            r#"{{
            "asset": {{ "version": "2.0" }},
            "meshes": [{{ "primitives": [{{ "attributes": {{ "POSITION": 0 }} }}] }}],
            "buffers": [{{ "byteLength": {} }}],
            "bufferViews": [{{ "buffer": 0, "byteOffset": {}, "byteLength": {} }}],
            "accessors": [{{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }}]
        }}"#,
            bin_nouv.len(), pn_off, pn_len
        );
        let p_nouv = parse_glb(&build_test_glb(&json_nouv, &bin_nouv)).unwrap();
        for v in 0..3 {
            let o = v * 14;
            let n = Vec3::new(p_nouv.primitives[0].vertices[o + 3], p_nouv.primitives[0].vertices[o + 4], p_nouv.primitives[0].vertices[o + 5]);
            let t = Vec3::new(p_nouv.primitives[0].vertices[o + 10], p_nouv.primitives[0].vertices[o + 11], p_nouv.primitives[0].vertices[o + 12]);
            let tw = p_nouv.primitives[0].vertices[o + 13];
            assert!(is_finite_vec3(t) && tw.is_finite());
            assert!((t.length() - 1.0).abs() < 1e-4);
            assert!(n.dot(t).abs() < 1e-4);
        }
    }

    #[test]
    fn simple_morph_applies_mesh_and_node_weights_including_sparse_targets() {
        let mut bin = Vec::new();
        // Base triangle in XY plane
        let (p_off, p_len) = push_f32s(&mut bin, &[0.0, 0.0, 0.0, 2.0, 0.0, 0.0, 0.0, 2.0, 0.0]);
        // Target 0: dense POSITION delta lifts vertex 2 by +4 in Z
        let (t0_off, t0_len) = push_f32s(&mut bin, &[0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 4.0]);
        // Target 1: SPARSE (no base bufferView!) POSITION delta lifts vertex 1 by +10 in Y
        let sp_idx_off = bin.len();
        bin.push(1u8);
        let sp_idx_len = 1;
        let (sp_val_off, sp_val_len) = push_f32s(&mut bin, &[0.0, 10.0, 0.0]);

        let json = format!(
            r#"{{
            "asset": {{ "version": "2.0" }},
            "nodes": [
                {{ "mesh": 0 }},
                {{ "mesh": 0, "weights": [1.0, 0.5] }}
            ],
            "meshes": [{{
                "weights": [0.5, 0.0],
                "primitives": [{{
                    "attributes": {{ "POSITION": 0 }},
                    "targets": [
                        {{ "POSITION": 1 }},
                        {{ "POSITION": 2 }}
                    ]
                }}]
            }}],
            "buffers": [{{ "byteLength": {} }}],
            "bufferViews": [
                {{ "buffer": 0, "byteOffset": {}, "byteLength": {} }},
                {{ "buffer": 0, "byteOffset": {}, "byteLength": {} }},
                {{ "buffer": 0, "byteOffset": {}, "byteLength": {} }},
                {{ "buffer": 0, "byteOffset": {}, "byteLength": {} }}
            ],
            "accessors": [
                {{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }},
                {{ "bufferView": 1, "componentType": 5126, "count": 3, "type": "VEC3" }},
                {{
                    "componentType": 5126,
                    "count": 3,
                    "type": "VEC3",
                    "sparse": {{
                        "count": 1,
                        "indices": {{ "bufferView": 2, "componentType": 5121 }},
                        "values": {{ "bufferView": 3 }}
                    }}
                }}
            ]
        }}"#,
            bin.len(),
            p_off, p_len,
            t0_off, t0_len,
            sp_idx_off, sp_idx_len,
            sp_val_off, sp_val_len
        );

        let parsed = parse_glb(&build_test_glb(&json, &bin)).expect("SimpleMorph GLB must parse");
        assert_eq!(parsed.nodes.len(), 2);
        // Node 0 uses mesh.weights = [0.5, 0.0] -> v2.z = 2.0, v1.y = 0.0
        let p0 = &parsed.primitives[parsed.nodes[0].primitive_start as usize];
        assert!((p0.vertices[2 * 14 + 2] - 2.0).abs() < 1e-4);
        assert!((p0.vertices[14 + 1] - 0.0).abs() < 1e-4);
        assert!((p0.aabb_max[2] - 2.0).abs() < 1e-4);

        // Node 1 overrides weights = [1.0, 0.5] -> v2.z = 4.0, v1.y = 5.0 (from sparse target!)
        let p1 = &parsed.primitives[parsed.nodes[1].primitive_start as usize];
        assert!((p1.vertices[2 * 14 + 2] - 4.0).abs() < 1e-4);
        assert!((p1.vertices[14 + 1] - 5.0).abs() < 1e-4);
        assert!((p1.aabb_max[1] - 5.0).abs() < 1e-4);
        assert!((p1.aabb_max[2] - 4.0).abs() < 1e-4);
        // Normals & bounds must all be finite and unit-length
        for v in 0..3 {
            let o = v * 14;
            let n = Vec3::new(p1.vertices[o + 3], p1.vertices[o + 4], p1.vertices[o + 5]);
            assert!(is_finite_vec3(n) && (n.length() - 1.0).abs() < 1e-4);
        }
    }

    #[test]
    fn khr_texture_transform_normalized_u8_u16_attributes_and_degenerate_triangles() {
        let mut bin = Vec::new();
        // Triangle 0 is valid, Triangle 1 is degenerate (zero-area collinear), Triangle 2 has duplicate vertex
        let (p_off, p_len) = push_f32s(
            &mut bin,
            &[
                0.0, 0.0, 0.0,
                1.0, 0.0, 0.0,
                0.0, 1.0, 0.0,
                // Collinear vertices
                0.0, 0.0, 0.0,
                1.0, 0.0, 0.0,
                2.0, 0.0, 0.0,
            ],
        );
        // Normalized U16 TEXCOORD_0: (0,0), (1,0), (0,1), (0.5,0.5), (0.5,0.5), (0.5,0.5)
        let (uv_off, uv_len) = push_u16s(&mut bin, &[0, 0, 65535, 0, 0, 65535, 32768, 32768, 32768, 32768, 32768, 32768]);
        // Normalized U8 COLOR_0 (VEC4)
        while !bin.len().is_multiple_of(4) {
            bin.push(0);
        }
        let col_off = bin.len();
        let col_bytes: [u8; 24] = [
            255, 0, 0, 255,
            0, 255, 0, 255,
            0, 0, 255, 128,
            255, 255, 255, 255,
            128, 128, 128, 255,
            0, 0, 0, 255,
        ];
        bin.extend_from_slice(&col_bytes);
        let col_len = col_bytes.len();

        let json = format!(
            r#"{{
            "asset": {{ "version": "2.0" }},
            "materials": [{{
                "pbrMetallicRoughness": {{
                    "baseColorTexture": {{
                        "index": 0,
                        "extensions": {{
                            "KHR_texture_transform": {{
                                "offset": [0.25, 0.5],
                                "rotation": {},
                                "scale": [2.0, 3.0]
                            }}
                        }}
                    }}
                }}
            }}],
            "textures": [{{ "source": 0 }}],
            "images": [{{ "mimeType": "image/png" }}],
            "meshes": [{{
                "primitives": [{{
                    "attributes": {{ "POSITION": 0, "TEXCOORD_0": 1, "COLOR_0": 2 }},
                    "material": 0
                }}]
            }}],
            "buffers": [{{ "byteLength": {} }}],
            "bufferViews": [
                {{ "buffer": 0, "byteOffset": {}, "byteLength": {} }},
                {{ "buffer": 0, "byteOffset": {}, "byteLength": {} }},
                {{ "buffer": 0, "byteOffset": {}, "byteLength": {} }}
            ],
            "accessors": [
                {{ "bufferView": 0, "componentType": 5126, "count": 6, "type": "VEC3" }},
                {{ "bufferView": 1, "componentType": 5123, "normalized": true, "count": 6, "type": "VEC2" }},
                {{ "bufferView": 2, "componentType": 5121, "normalized": true, "count": 6, "type": "VEC4" }}
            ]
        }}"#,
            FRAC_PI_2,
            bin.len(),
            p_off, p_len,
            uv_off, uv_len,
            col_off, col_len
        );

        let parsed = parse_glb(&build_test_glb(&json, &bin)).expect("KHR_texture_transform + U8/U16 GLB must parse");
        let prim = &parsed.primitives[0];
        // Non-indexed -> 6 sequential indices
        assert_eq!(prim.indices, vec![0, 1, 2, 3, 4, 5]);
        // Vertex 1 raw UV = (1, 0), scale (2, 3) -> (2, 0), rot +pi/2 -> (0, -2), offset (0.25, 0.5) -> (0.25, -1.5)
        assert!((prim.vertices[14 + 6] - 0.25).abs() < 1e-3);
        assert!((prim.vertices[14 + 7] - (-1.5)).abs() < 1e-3);
        // Normalized U8 COLOR_0 decoded cleanly
        assert_eq!(prim.colors.len(), 24);
        assert!((prim.colors[0] - 1.0).abs() < 1e-3 && (prim.colors[1] - 0.0).abs() < 1e-3);
        assert!((prim.colors[2 * 4 + 3] - (128.0 / 255.0)).abs() < 1e-3);
        // Degenerate collinear vertices 3,4,5 MUST have finite unit normals & tangents (0 NaN!)
        for v in 0..6 {
            let o = v * 14;
            for k in 0..14 {
                assert!(prim.vertices[o + k].is_finite(), "NaN/Inf at v={} k={}", v, k);
            }
            let n = Vec3::new(prim.vertices[o + 3], prim.vertices[o + 4], prim.vertices[o + 5]);
            let t = Vec3::new(prim.vertices[o + 10], prim.vertices[o + 11], prim.vertices[o + 12]);
            assert!((n.length() - 1.0).abs() < 1e-4);
            assert!((t.length() - 1.0).abs() < 1e-4);
        }
    }

    #[test]
    fn rejects_cyclic_node_graphs_and_negative_offsets_cleanly() {
        // 1. 2-node cycle: 0 -> 1 -> 0
        let cyclic_json = r#"{
            "asset": { "version": "2.0" },
            "nodes": [
                { "children": [1] },
                { "children": [0] }
            ]
        }"#;
        assert_eq!(parse_glb(&build_test_glb(cyclic_json, &[])).unwrap_err(), GltfError::CyclicNodeGraph);

        // 2. Self-cycle: 0 -> 0
        let self_cycle_json = r#"{ "asset": { "version": "2.0" }, "nodes": [{ "children": [0] }] }"#;
        assert_eq!(parse_glb(&build_test_glb(self_cycle_json, &[])).unwrap_err(), GltfError::CyclicNodeGraph);

        // 3. Negative byteOffset
        let neg_off_json = r#"{
            "asset": { "version": "2.0" },
            "bufferViews": [{ "buffer": 0, "byteOffset": -16, "byteLength": 32 }]
        }"#;
        assert!(matches!(parse_glb(&build_test_glb(neg_off_json, &[])), Err(GltfError::InvalidAccessor(_))));

        // 4. Huge OOM accessor count without bufferView
        let huge_count_json = r#"{
            "asset": { "version": "2.0" },
            "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 } }] }],
            "accessors": [{ "componentType": 5126, "count": 999999999, "type": "VEC3" }]
        }"#;
        assert!(matches!(parse_glb(&build_test_glb(huge_count_json, &[])), Err(GltfError::InvalidAccessor(_))));
    }

    #[test]
    fn adversarial_malformed_glb_mutation_corpus_never_panics() {
        // Build a rich valid baseline GLB (mesh + sparse + material + node + anim)
        let mut bin = Vec::new();
        let (p_off, p_len) = push_f32s(&mut bin, &[0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0]);
        let (i_off, i_len) = push_u16s(&mut bin, &[0, 1, 2]);
        let valid_json = format!(
            r#"{{
            "asset": {{ "version": "2.0" }},
            "nodes": [{{ "mesh": 0, "translation": [1, 2, 3] }}],
            "meshes": [{{ "primitives": [{{ "attributes": {{ "POSITION": 0 }}, "indices": 1 }}] }}],
            "buffers": [{{ "byteLength": {} }}],
            "bufferViews": [
                {{ "buffer": 0, "byteOffset": {}, "byteLength": {} }},
                {{ "buffer": 0, "byteOffset": {}, "byteLength": {} }}
            ],
            "accessors": [
                {{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }},
                {{ "bufferView": 1, "componentType": 5123, "count": 3, "type": "SCALAR" }}
            ]
        }}"#,
            bin.len(), p_off, p_len, i_off, i_len
        );
        let baseline = build_test_glb(&valid_json, &bin);
        assert!(parse_glb(&baseline).is_ok());

        let mut cases: Vec<Vec<u8>> = Vec::new();
        // 1..15: Truncations at every header/chunk boundary
        for len in [0usize, 1, 4, 8, 12, 16, 19, 20, 24, 32, 64, 120, baseline.len() - 12, baseline.len() - 4, baseline.len() - 1] {
            cases.push(baseline[..len.min(baseline.len())].to_vec());
        }
        // 16..20: Bogus header total lengths, chunk lengths (including u32::MAX overflow!), version 1 & 99
        for &(off, val) in &[
            (4usize, 1u32),
            (4, 99),
            (8, 0xFFFF_FFFF),
            (12, 0xFFFF_FFF8),
            (12, 0),
        ] {
            let mut m = baseline.clone();
            m[off..off + 4].copy_from_slice(&val.to_le_bytes());
            cases.push(m);
        }
        // 21..25: Invalid UTF-8 in JSON chunk, deep JSON nesting, non-object JSON root, bogus escape
        cases.push(build_test_glb("{\"asset\": \"\u{007f}\"}", &[]));
        {
            let mut bad_utf8 = baseline.clone();
            bad_utf8[22] = 0xFF;
            bad_utf8[23] = 0xFE;
            cases.push(bad_utf8);
        }
        let deep_nest = format!("{}{}", "[".repeat(256), "]".repeat(256));
        cases.push(build_test_glb(&deep_nest, &[]));
        cases.push(build_test_glb("[1,2,3]", &[]));
        cases.push(build_test_glb("{\"a\":\"\\uZZZZ\"}", &[]));
        // 26..30: Semantic JSON attacks (huge offsets, negative lengths, OOB vertex index, NaN position bytes)
        cases.push(build_test_glb(r#"{"bufferViews":[{"byteOffset":4294967290,"byteLength":100}]}"#, &[]));
        cases.push(build_test_glb(r#"{"bufferViews":[{"byteOffset":0,"byteLength":-1}]}"#, &[]));
        cases.push(build_test_glb(
            r#"{"meshes":[{"primitives":[{"attributes":{"POSITION":0},"indices":1}]}],"bufferViews":[{"byteOffset":0,"byteLength":36},{"byteOffset":36,"byteLength":6}],"accessors":[{"bufferView":0,"componentType":5126,"count":3,"type":"VEC3"},{"bufferView":1,"componentType":5123,"count":3,"type":"SCALAR"}]}"#,
            &[0u8; 36].into_iter().chain([0u8, 0, 1, 0, 99, 0]).collect::<Vec<u8>>(),
        ));
        {
            // NaN float in POSITION buffer
            let mut nan_bin = Vec::new();
            let _ = push_f32s(&mut nan_bin, &[f32::NAN, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0]);
            let _ = push_u16s(&mut nan_bin, &[0, 1, 2]);
            cases.push(build_test_glb(&valid_json, &nan_bin));
        }
        cases.push(build_test_glb(r#"{"nodes":[{"matrix":[1,2,3]}]}"#, &[]));

        // 31..70: 40 deterministic PRNG byte-flipped & spliced adversarial mutations (total 70 cases!)
        let mut seed = 0x9E37_79B9_7F4A_7C15u64;
        let mut next_u64 = || -> u64 {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed
        };
        for i in 0..40 {
            let mut m = baseline.clone();
            let flips = 1 + (i % 7);
            for _ in 0..flips {
                let idx = (next_u64() as usize) % m.len();
                m[idx] ^= (next_u64() & 0xFF) as u8;
            }
            if i % 5 == 0 {
                // Keep valid GLB header magic/version to exercise deeper JSON & BIN paths
                m[0..4].copy_from_slice(&GLB_MAGIC.to_le_bytes());
                m[4..8].copy_from_slice(&2u32.to_le_bytes());
            }
            cases.push(m);
        }

        assert!(cases.len() >= 65, "corpus must contain 60+ adversarial cases");
        for (ci, bytes) in cases.iter().enumerate() {
            // Must NEVER panic; either Ok with finite vertices or clean Err!
            if let Ok(parsed) = parse_glb(bytes) {
                for prim in &parsed.primitives {
                    for &f in &prim.vertices {
                        assert!(f.is_finite(), "adversarial case {} produced non-finite vertex", ci);
                    }
                }
            }
        }
    }

    #[test]
    fn parses_real_official_threejs_glbs_littlest_tokyo_helmet_robot() {
        let base = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../apps/benchmark/public/models");

        let tokyo_path = base.join("LittlestTokyo.glb");
        if tokyo_path.exists() {
            let bytes = std::fs::read(&tokyo_path).unwrap();
            let parsed = parse_glb(&bytes).expect("LittlestTokyo.glb must parse cleanly");
            assert_eq!(parsed.nodes.len(), 214);
            assert_eq!(parsed.primitives.len(), 71);
            assert_eq!(parsed.primitives.iter().filter(|p| p.draco.is_some()).count(), 71);
            assert_eq!(parsed.materials.len(), 15);
            assert_eq!(parsed.images.len(), 4);
            assert_eq!(parsed.animations.len(), 1);
            assert_eq!(parsed.animations[0].channels.len(), 96);
            assert!(parsed.animations[0].duration > 1.0);
            assert_eq!(parsed.skins.len(), 1);
            assert_eq!(parsed.skins[0].joints.len(), 32);
            assert_eq!(parsed.skins[0].inverse_bind_matrices.len(), 32 * 16);
        }

        let helmet_path = base.join("DamagedHelmet.glb");
        if helmet_path.exists() {
            let bytes = std::fs::read(&helmet_path).unwrap();
            let parsed = parse_glb(&bytes).expect("DamagedHelmet.glb must parse cleanly");
            assert_eq!(parsed.primitives.len(), 1);
            assert!(parsed.primitives[0].vertices.len() > 1000);
            assert_eq!(parsed.images.len(), 5);
            assert!(parsed.materials[0].normal_image >= 0);
            assert!(parsed.materials[0].occlusion_image >= 0);
            assert!(parsed.materials[0].emissive_image >= 0);
        }

        let robot_path = base.join("RobotExpressive.glb");
        if robot_path.exists() {
            let bytes = std::fs::read(&robot_path).unwrap();
            let parsed = parse_glb(&bytes).expect("RobotExpressive.glb must parse cleanly");
            assert_eq!(parsed.animations.len(), 14);
            assert_eq!(parsed.skins.len(), 2);
            assert!(parsed.primitives.iter().any(|p| !p.skin_joints.is_empty()));
        }
    }

    #[test]
    fn parses_khr_materials_emissive_strength_ior_and_unlit() {
        let pos: [f32; 9] = [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
        let mut bin = Vec::new();
        for f in pos {
            bin.extend_from_slice(&f.to_le_bytes());
        }
        let json = format!(
            r#"{{
              "asset": {{ "version": "2.0" }},
              "extensionsUsed": ["KHR_materials_emissive_strength", "KHR_materials_ior", "KHR_materials_unlit"],
              "buffers": [{{ "byteLength": {} }}],
              "bufferViews": [{{ "buffer": 0, "byteOffset": 0, "byteLength": {} }}],
              "accessors": [{{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }}],
              "materials": [
                {{
                  "name": "NeonDiamond",
                  "pbrMetallicRoughness": {{ "baseColorFactor": [0.9, 0.95, 1.0, 1.0], "metallicFactor": 0.0, "roughnessFactor": 0.08 }},
                  "emissiveFactor": [0.2, 0.8, 1.0],
                  "extensions": {{
                    "KHR_materials_emissive_strength": {{ "emissiveStrength": 12.5 }},
                    "KHR_materials_ior": {{ "ior": 2.417 }}
                  }}
                }},
                {{
                  "name": "UnlitZeroF0",
                  "pbrMetallicRoughness": {{ "baseColorFactor": [1.0, 0.4, 0.1, 1.0] }},
                  "extensions": {{
                    "KHR_materials_ior": {{ "ior": 0.0 }},
                    "KHR_materials_unlit": {{}}
                  }}
                }},
                {{
                  "name": "DefaultPbr",
                  "pbrMetallicRoughness": {{ "baseColorFactor": [0.5, 0.5, 0.5, 1.0] }}
                }}
              ],
              "meshes": [{{ "primitives": [{{ "attributes": {{ "POSITION": 0 }}, "material": 0 }}] }}],
              "nodes": [{{ "mesh": 0 }}],
              "scenes": [{{ "nodes": [0] }}],
              "scene": 0
            }}"#,
            bin.len(),
            bin.len()
        );
        let mut json_bytes = json.into_bytes();
        while !json_bytes.len().is_multiple_of(4) {
            json_bytes.push(b' ');
        }
        while !bin.len().is_multiple_of(4) {
            bin.push(0);
        }
        let total_len = 12 + 8 + json_bytes.len() + 8 + bin.len();
        let mut glb = Vec::with_capacity(total_len);
        glb.extend_from_slice(&GLB_MAGIC.to_le_bytes());
        glb.extend_from_slice(&2u32.to_le_bytes());
        glb.extend_from_slice(&(total_len as u32).to_le_bytes());
        glb.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
        glb.extend_from_slice(&CHUNK_JSON.to_le_bytes());
        glb.extend_from_slice(&json_bytes);
        glb.extend_from_slice(&(bin.len() as u32).to_le_bytes());
        glb.extend_from_slice(&CHUNK_BIN.to_le_bytes());
        glb.extend_from_slice(&bin);

        let parsed = parse_glb(&glb).expect("KHR materials GLB must parse");
        assert_eq!(parsed.materials.len(), 3);

        let m0 = &parsed.materials[0];
        assert!((m0.emissive_strength - 12.5).abs() < 1e-4);
        assert!((m0.ior - 2.417).abs() < 1e-4);
        assert!(!m0.unlit);

        let m1 = &parsed.materials[1];
        assert!((m1.emissive_strength - 1.0).abs() < 1e-4);
        assert!((m1.ior - 0.0).abs() < 1e-4);
        assert!(m1.unlit);

        let m2 = &parsed.materials[2];
        assert!((m2.emissive_strength - 1.0).abs() < 1e-4);
        assert!((m2.ior - 1.5).abs() < 1e-4);
        assert!(!m2.unlit);
        assert!((m2.clearcoat - 0.0).abs() < 1e-4);
        assert!((m2.clearcoat_roughness - 0.0).abs() < 1e-4);
    }

    #[test]
    fn parses_khr_materials_clearcoat() {
        let pos: [f32; 9] = [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
        let mut bin = Vec::new();
        for f in pos {
            bin.extend_from_slice(&f.to_le_bytes());
        }
        let json = format!(
            r#"{{
              "asset": {{ "version": "2.0" }},
              "extensionsUsed": ["KHR_materials_clearcoat"],
              "buffers": [{{ "byteLength": {} }}],
              "bufferViews": [{{ "buffer": 0, "byteOffset": 0, "byteLength": {} }}],
              "accessors": [{{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }}],
              "materials": [
                {{
                  "name": "CarPaintRed",
                  "pbrMetallicRoughness": {{ "baseColorFactor": [0.7, 0.04, 0.04, 1.0], "metallicFactor": 0.4, "roughnessFactor": 0.35 }},
                  "extensions": {{
                    "KHR_materials_clearcoat": {{ "clearcoatFactor": 0.92, "clearcoatRoughnessFactor": 0.06 }}
                  }}
                }}
              ],
              "meshes": [{{ "primitives": [{{ "attributes": {{ "POSITION": 0 }}, "material": 0 }}] }}],
              "nodes": [{{ "mesh": 0 }}],
              "scenes": [{{ "nodes": [0] }}],
              "scene": 0
            }}"#,
            bin.len(),
            bin.len()
        );
        let mut json_bytes = json.into_bytes();
        while !json_bytes.len().is_multiple_of(4) {
            json_bytes.push(b' ');
        }
        while !bin.len().is_multiple_of(4) {
            bin.push(0);
        }
        let total_len = 12 + 8 + json_bytes.len() + 8 + bin.len();
        let mut glb = Vec::with_capacity(total_len);
        glb.extend_from_slice(&GLB_MAGIC.to_le_bytes());
        glb.extend_from_slice(&2u32.to_le_bytes());
        glb.extend_from_slice(&(total_len as u32).to_le_bytes());
        glb.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
        glb.extend_from_slice(&CHUNK_JSON.to_le_bytes());
        glb.extend_from_slice(&json_bytes);
        glb.extend_from_slice(&(bin.len() as u32).to_le_bytes());
        glb.extend_from_slice(&CHUNK_BIN.to_le_bytes());
        glb.extend_from_slice(&bin);

        let parsed = parse_glb(&glb).expect("clearcoat GLB must parse");
        assert!((parsed.materials[0].clearcoat - 0.92).abs() < 1e-4);
        assert!((parsed.materials[0].clearcoat_roughness - 0.06).abs() < 1e-4);
    }

    #[test]
    fn parses_khr_lights_punctual_directional_point_and_spot() {
        let json = r#"{
          "asset": { "version": "2.0" },
          "extensionsUsed": ["KHR_lights_punctual"],
          "extensions": {
            "KHR_lights_punctual": {
              "lights": [
                { "name": "Sun", "type": "directional", "color": [1.0, 0.95, 0.85], "intensity": 3415.0 },
                { "name": "Lamp", "type": "point", "color": [0.9, 0.6, 0.2], "intensity": 5435.14, "range": 18.0 },
                {
                  "name": "StageSpot",
                  "type": "spot",
                  "color": [0.3, 0.7, 1.0],
                  "intensity": 12000.0,
                  "range": 35.0,
                  "spot": { "innerConeAngle": 0.25, "outerConeAngle": 0.65 }
                }
              ]
            }
          },
          "nodes": [
            { "rotation": [-0.3826834, 0.0, 0.0, 0.9238795], "extensions": { "KHR_lights_punctual": { "light": 0 } } },
            { "translation": [2.0, 4.0, 1.0], "extensions": { "KHR_lights_punctual": { "light": 1 } } },
            { "translation": [-3.0, 5.0, 2.0], "extensions": { "KHR_lights_punctual": { "light": 2 } } },
            { "extensions": { "KHR_lights_punctual": { "light": 99 } } }
          ],
          "scenes": [{ "nodes": [0, 1, 2, 3] }],
          "scene": 0
        }"#;
        let glb = build_test_glb(json, &[]);
        let parsed = parse_glb(&glb).expect("KHR_lights_punctual GLB must parse");
        assert_eq!(parsed.lights.len(), 3);
        assert_eq!(parsed.lights[0].kind, LIGHT_DIRECTIONAL);
        assert!((parsed.lights[0].intensity - 3415.0).abs() < 1e-2);
        assert_eq!(parsed.lights[1].kind, LIGHT_POINT);
        assert!((parsed.lights[1].range - 18.0).abs() < 1e-4);
        assert_eq!(parsed.lights[2].kind, LIGHT_SPOT);
        assert!((parsed.lights[2].inner_cone_angle - 0.25).abs() < 1e-4);
        assert!((parsed.lights[2].outer_cone_angle - 0.65).abs() < 1e-4);
        assert_eq!(parsed.nodes[0].light_index, 0);
        assert_eq!(parsed.nodes[1].light_index, 1);
        assert_eq!(parsed.nodes[2].light_index, 2);
        assert_eq!(parsed.nodes[3].light_index, -1); // out-of-bounds clamped safely to -1
    }

    #[test]
    fn parses_khr_materials_sheen() {
        let json = r#"{
          "asset": { "version": "2.0" },
          "extensionsUsed": ["KHR_materials_sheen"],
          "materials": [
            {
              "name": "RoyalVelvet",
              "pbrMetallicRoughness": { "baseColorFactor": [0.12, 0.03, 0.18, 1.0], "roughnessFactor": 0.82 },
              "extensions": {
                "KHR_materials_sheen": { "sheenColorFactor": [0.88, 0.72, 0.96], "sheenRoughnessFactor": 0.48 }
              }
            }
          ]
        }"#;
        let glb = build_test_glb(json, &[]);
        let parsed = parse_glb(&glb).expect("KHR_materials_sheen GLB must parse");
        assert!((parsed.materials[0].sheen_color[0] - 0.88).abs() < 1e-4);
        assert!((parsed.materials[0].sheen_color[1] - 0.72).abs() < 1e-4);
        assert!((parsed.materials[0].sheen_color[2] - 0.96).abs() < 1e-4);
        assert!((parsed.materials[0].sheen_roughness - 0.48).abs() < 1e-4);
    }

    #[test]
    fn parses_khr_materials_specular() {
        let json = r#"{
          "asset": { "version": "2.0" },
          "extensionsUsed": ["KHR_materials_specular"],
          "materials": [
            {
              "name": "TintedDielectric",
              "pbrMetallicRoughness": { "baseColorFactor": [0.4, 0.4, 0.4, 1.0], "roughnessFactor": 0.25 },
              "extensions": {
                "KHR_materials_specular": { "specularFactor": 0.65, "specularColorFactor": [1.0, 0.45, 0.2] }
              }
            }
          ]
        }"#;
        let glb = build_test_glb(json, &[]);
        let parsed = parse_glb(&glb).expect("KHR_materials_specular GLB must parse");
        assert!((parsed.materials[0].specular_factor - 0.65).abs() < 1e-4);
        assert!((parsed.materials[0].specular_color[0] - 1.0).abs() < 1e-4);
        assert!((parsed.materials[0].specular_color[1] - 0.45).abs() < 1e-4);
        assert!((parsed.materials[0].specular_color[2] - 0.2).abs() < 1e-4);
    }

    #[test]
    fn parses_khr_materials_iridescence() {
        let json = r#"{
          "asset": { "version": "2.0" },
          "extensionsUsed": ["KHR_materials_iridescence"],
          "materials": [
            {
              "name": "SoapTitanium",
              "pbrMetallicRoughness": { "baseColorFactor": [0.8, 0.85, 0.9, 1.0], "metallicFactor": 0.9, "roughnessFactor": 0.12 },
              "extensions": {
                "KHR_materials_iridescence": {
                  "iridescenceFactor": 0.85,
                  "iridescenceIor": 1.62,
                  "iridescenceThicknessMinimum": 150.0,
                  "iridescenceThicknessMaximum": 520.0
                }
              }
            }
          ]
        }"#;
        let glb = build_test_glb(json, &[]);
        let parsed = parse_glb(&glb).expect("KHR_materials_iridescence GLB must parse");
        assert!((parsed.materials[0].iridescence - 0.85).abs() < 1e-4);
        assert!((parsed.materials[0].iridescence_ior - 1.62).abs() < 1e-4);
        assert!((parsed.materials[0].iridescence_thickness - 520.0).abs() < 1e-3);
    }

    #[test]
    fn parses_khr_materials_anisotropy() {
        let json = r#"{
          "asset": { "version": "2.0" },
          "extensionsUsed": ["KHR_materials_anisotropy"],
          "materials": [
            {
              "name": "BrushedTitanium",
              "pbrMetallicRoughness": { "baseColorFactor": [0.7, 0.72, 0.75, 1.0], "metallicFactor": 1.0, "roughnessFactor": 0.25 },
              "extensions": {
                "KHR_materials_anisotropy": { "anisotropyStrength": 0.78, "anisotropyRotation": 0.625 }
              }
            }
          ]
        }"#;
        let glb = build_test_glb(json, &[]);
        let parsed = parse_glb(&glb).expect("KHR_materials_anisotropy GLB must parse");
        assert!((parsed.materials[0].anisotropy - 0.78).abs() < 1e-4);
        assert!((parsed.materials[0].anisotropy_rotation - 0.625).abs() < 1e-4);
    }

    #[test]
    fn parses_khr_materials_transmission() {
        let json = r#"{
          "asset": { "version": "2.0" },
          "extensionsUsed": ["KHR_materials_transmission", "KHR_materials_ior"],
          "materials": [
            {
              "name": "SapphireCrystal",
              "pbrMetallicRoughness": { "baseColorFactor": [0.95, 0.98, 1.0, 1.0], "roughnessFactor": 0.04 },
              "extensions": {
                "KHR_materials_transmission": { "transmissionFactor": 0.94 },
                "KHR_materials_ior": { "ior": 1.77 }
              }
            }
          ]
        }"#;
        let glb = build_test_glb(json, &[]);
        let parsed = parse_glb(&glb).expect("KHR_materials_transmission GLB must parse");
        assert!((parsed.materials[0].transmission - 0.94).abs() < 1e-4);
        assert!((parsed.materials[0].ior - 1.77).abs() < 1e-4);
        assert_eq!(parsed.materials[0].alpha_mode, ALPHA_BLEND);
    }

    #[test]
    fn parses_gltf_cameras_perspective_orthographic_and_node_bindings() {
        let json = r#"{
          "asset": { "version": "2.0" },
          "cameras": [
            {
              "name": "HeroShot",
              "type": "perspective",
              "perspective": { "aspectRatio": 1.7777778, "yfov": 0.7853982, "znear": 0.1, "zfar": 250.0 }
            },
            {
              "name": "InfinitePersp",
              "type": "perspective",
              "perspective": { "yfov": 0.9, "znear": 0.05 }
            },
            {
              "name": "IsoDraft",
              "type": "orthographic",
              "orthographic": { "xmag": 4.0, "ymag": 2.25, "znear": 0.01, "zfar": 100.0 }
            }
          ],
          "nodes": [
            { "name": "HeroCamNode", "translation": [0.0, 2.5, 6.0], "camera": 0 },
            { "name": "OrthoCamNode", "translation": [10.0, 10.0, 10.0], "camera": 2 },
            { "name": "InvalidCamNode", "camera": 99 }
          ],
          "scenes": [{ "nodes": [0, 1, 2] }],
          "scene": 0
        }"#;
        let glb = build_test_glb(json, &[]);
        let parsed = parse_glb(&glb).expect("glTF cameras GLB must parse");
        assert_eq!(parsed.cameras.len(), 3);
        assert_eq!(parsed.cameras[0].name, "HeroShot");
        assert_eq!(parsed.cameras[0].kind, CAMERA_PERSPECTIVE);
        assert!((parsed.cameras[0].yfov - core::f32::consts::FRAC_PI_4).abs() < 1e-4);
        assert!((parsed.cameras[0].aspect_or_xmag - 1.777_777_8).abs() < 1e-4);
        assert!((parsed.cameras[0].znear - 0.1).abs() < 1e-4);
        assert!((parsed.cameras[0].zfar - 250.0).abs() < 1e-3);

        assert_eq!(parsed.cameras[1].zfar, 0.0); // infinite perspective
        assert_eq!(parsed.cameras[2].kind, CAMERA_ORTHOGRAPHIC);
        assert!((parsed.cameras[2].aspect_or_xmag - 4.0).abs() < 1e-4);
        assert!((parsed.cameras[2].yfov - 2.25).abs() < 1e-4);

        assert_eq!(parsed.nodes[0].camera_index, 0);
        assert_eq!(parsed.nodes[1].camera_index, 2);
        assert_eq!(parsed.nodes[2].camera_index, -1); // out-of-bounds clamped safely
    }

    #[test]
    fn parses_khr_materials_volume() {
        let json = r#"{
          "asset": { "version": "2.0" },
          "extensionsUsed": ["KHR_materials_transmission", "KHR_materials_volume"],
          "materials": [
            {
              "name": "EmeraldGlass",
              "pbrMetallicRoughness": { "baseColorFactor": [1.0, 1.0, 1.0, 1.0], "roughnessFactor": 0.05 },
              "extensions": {
                "KHR_materials_transmission": { "transmissionFactor": 0.96 },
                "KHR_materials_volume": {
                  "thicknessFactor": 1.25,
                  "attenuationDistance": 0.5,
                  "attenuationColor": [0.18, 0.88, 0.42]
                }
              }
            }
          ]
        }"#;
        let glb = build_test_glb(json, &[]);
        let parsed = parse_glb(&glb).expect("KHR_materials_volume GLB must parse");
        assert!((parsed.materials[0].thickness_factor - 1.25).abs() < 1e-4);
        assert!((parsed.materials[0].attenuation_distance - 0.5).abs() < 1e-4);
        assert!((parsed.materials[0].attenuation_color[0] - 0.18).abs() < 1e-4);
        assert!((parsed.materials[0].attenuation_color[1] - 0.88).abs() < 1e-4);
        assert!((parsed.materials[0].attenuation_color[2] - 0.42).abs() < 1e-4);
    }

    #[test]
    fn parses_khr_materials_dispersion() {
        let json = r#"{
          "asset": { "version": "2.0" },
          "extensionsUsed": ["KHR_materials_ior", "KHR_materials_transmission", "KHR_materials_dispersion"],
          "materials": [
            {
              "name": "DiamondPrism",
              "pbrMetallicRoughness": { "baseColorFactor": [1.0, 1.0, 1.0, 1.0], "roughnessFactor": 0.02 },
              "extensions": {
                "KHR_materials_ior": { "ior": 2.417 },
                "KHR_materials_transmission": { "transmissionFactor": 0.98 },
                "KHR_materials_dispersion": { "dispersion": 0.45 }
              }
            }
          ]
        }"#;
        let glb = build_test_glb(json, &[]);
        let parsed = parse_glb(&glb).expect("KHR_materials_dispersion GLB must parse");
        assert!((parsed.materials[0].ior - 2.417).abs() < 1e-4);
        assert!((parsed.materials[0].transmission - 0.98).abs() < 1e-4);
        assert!((parsed.materials[0].dispersion - 0.45).abs() < 1e-4);
    }

    #[test]
    fn parses_ext_mesh_gpu_instancing_with_trs_and_negative_scale() {
        let mut bin = Vec::new();
        // Accessor 0: triangle POSITION (3x VEC3 = 36 B)
        for v in [0.0f32, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0] {
            bin.extend_from_slice(&v.to_le_bytes());
        }
        // Accessor 1: instance TRANSLATION (3x VEC3 = 36 B)
        let t_off = bin.len();
        for v in [1.0f32, 0.0, 0.0, 2.0, 3.0, 4.0, -5.0, 0.5, 2.0] {
            bin.extend_from_slice(&v.to_le_bytes());
        }
        // Accessor 2: instance ROTATION (3x VEC4 = 48 B)
        let r_off = bin.len();
        for v in [
            0.0f32, 0.0, 0.0, 1.0,
            0.0, 0.70710677, 0.0, 0.70710677,
            0.0, 0.0, 2.0, 0.0, // unnormalized -> auto-normalized to [0,0,1,0]
        ] {
            bin.extend_from_slice(&v.to_le_bytes());
        }
        // Accessor 3: instance SCALE (3x VEC3 = 36 B; 3rd instance mirrored X=-1)
        let s_off = bin.len();
        for v in [1.0f32, 1.0, 1.0, 2.0, 2.0, 2.0, -1.0, 1.5, 1.0] {
            bin.extend_from_slice(&v.to_le_bytes());
        }
        let json = format!(
            r#"{{
              "asset": {{ "version": "2.0" }},
              "extensionsUsed": ["EXT_mesh_gpu_instancing"],
              "buffers": [{{ "byteLength": {} }}],
              "bufferViews": [
                {{ "buffer": 0, "byteOffset": 0, "byteLength": 36 }},
                {{ "buffer": 0, "byteOffset": {t_off}, "byteLength": 36 }},
                {{ "buffer": 0, "byteOffset": {r_off}, "byteLength": 48 }},
                {{ "buffer": 0, "byteOffset": {s_off}, "byteLength": 36 }}
              ],
              "accessors": [
                {{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }},
                {{ "bufferView": 1, "componentType": 5126, "count": 3, "type": "VEC3" }},
                {{ "bufferView": 2, "componentType": 5126, "count": 3, "type": "VEC4" }},
                {{ "bufferView": 3, "componentType": 5126, "count": 3, "type": "VEC3" }}
              ],
              "meshes": [{{ "primitives": [{{ "attributes": {{ "POSITION": 0 }} }}] }}],
              "nodes": [
                {{
                  "name": "InstancedParent",
                  "mesh": 0,
                  "translation": [10.0, 0.0, 0.0],
                  "extensions": {{
                    "EXT_mesh_gpu_instancing": {{
                      "attributes": {{ "TRANSLATION": 1, "ROTATION": 2, "SCALE": 3 }}
                    }}
                  }}
                }}
              ],
              "scenes": [{{ "nodes": [0] }}],
              "scene": 0
            }}"#,
            bin.len()
        );
        let glb = build_test_glb(&json, &bin);
        let parsed = parse_glb(&glb).expect("EXT_mesh_gpu_instancing GLB must parse");
        assert_eq!(parsed.primitives.len(), 1);
        assert_eq!(parsed.nodes.len(), 4); // 1 group parent + 3 GPU instances
        assert_eq!(parsed.nodes[0].primitive_count, 0);
        assert!((parsed.nodes[0].translation[0] - 10.0).abs() < 1e-4);

        for node in &parsed.nodes[1..=3] {
            assert_eq!(node.parent, 0);
            assert_eq!(node.primitive_start, 0);
            assert_eq!(node.primitive_count, 1);
        }
        assert!((parsed.nodes[2].translation[1] - 3.0).abs() < 1e-4);
        assert!((parsed.nodes[2].scale[0] - 2.0).abs() < 1e-4);
        assert!(!parsed.nodes[2].negative_scale);
        assert!((parsed.nodes[3].rotation[2] - 1.0).abs() < 1e-4);
        assert!(parsed.nodes[3].negative_scale);
        assert!((parsed.nodes[3].world_determinant - (-1.5)).abs() < 1e-4);
    }
}
