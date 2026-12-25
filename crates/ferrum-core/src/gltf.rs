//! Zero-dependency binary glTF 2.0 (GLB) parser outputting GPU-ready 48-byte interleaved vertices
//! (`position: [f32; 3], normal: [f32; 3], uv: [f32; 2], tangent: [f32; 4]`), `u32` indices,
//! PBR materials, embedded image byte slices, and scene node hierarchies.

use crate::math::{Mat4, Vec3};

const GLB_MAGIC: u32 = 0x4654_6C67; // "glTF"
const CHUNK_JSON: u32 = 0x4E4F_534A; // "JSON"
const CHUNK_BIN: u32 = 0x004E_4942; // "BIN\0"

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GltfError {
    TooShort,
    InvalidMagic,
    UnsupportedVersion(u32),
    MissingJsonChunk,
    InvalidJson(String),
    InvalidAccessor(String),
}

#[derive(Debug, Clone)]
pub struct ParsedPrimitive {
    /// Interleaved 12 floats (48 bytes) per vertex: pos3, norm3, uv2, tangent4.
    pub vertices: Vec<f32>,
    pub indices: Vec<u32>,
    /// Local bounding sphere `[cx, cy, cz, radius]`.
    pub bounds: [f32; 4],
    /// Material index in `ParsedGlb::materials`, or `-1` for default material.
    pub material_index: i32,
}

#[derive(Debug, Clone)]
pub struct ParsedMaterial {
    pub base_color: [f32; 4],
    pub metallic: f32,
    pub roughness: f32,
    pub emissive: [f32; 3],
    pub base_color_image: i32,
    pub normal_image: i32,
    pub metallic_roughness_image: i32,
}

#[derive(Debug, Clone)]
pub struct ParsedImage {
    pub data: Vec<u8>,
    pub mime_type: String,
}

#[derive(Debug, Clone)]
pub struct ParsedNode {
    pub parent: i32,
    /// Range in `ParsedGlb::primitives` referenced by this node (multiple nodes may share a mesh).
    pub primitive_start: u32,
    pub primitive_count: u32,
    pub translation: [f32; 3],
    pub rotation: [f32; 4],
    pub scale: [f32; 3],
}

#[derive(Debug, Clone)]
pub struct ParsedGlb {
    pub primitives: Vec<ParsedPrimitive>,
    pub materials: Vec<ParsedMaterial>,
    pub images: Vec<ParsedImage>,
    pub nodes: Vec<ParsedNode>,
}

// ============================================================================
// Minimal RFC 8259 JSON parser (zero external crate dependencies)
// ============================================================================

#[derive(Debug, Clone)]
#[allow(dead_code)]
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

    fn as_f64(&self) -> Option<f64> {
        match self {
            Json::Num(n) => Some(*n),
            _ => None,
        }
    }

    fn as_u32(&self) -> Option<u32> {
        self.as_f64().map(|n| n as u32)
    }

    fn as_usize(&self) -> Option<usize> {
        self.as_f64().map(|n| n as usize)
    }

    fn as_f32(&self) -> Option<f32> {
        self.as_f64().map(|n| n as f32)
    }
}

struct JsonParser<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> JsonParser<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, pos: 0 }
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
                out.push(b as char);
            } else {
                // Multi-byte UTF-8 sequence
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
        Ok(Json::Num(n))
    }

    fn parse_array(&mut self) -> Result<Json, GltfError> {
        self.pos += 1; // '['
        let mut items = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b']') {
            self.pos += 1;
            return Ok(Json::Arr(items));
        }
        loop {
            items.push(self.parse_value()?);
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b']') => {
                    self.pos += 1;
                    return Ok(Json::Arr(items));
                }
                _ => return Err(GltfError::InvalidJson("expected ',' or ']'".into())),
            }
        }
    }

    fn parse_object(&mut self) -> Result<Json, GltfError> {
        self.pos += 1; // '{'
        let mut entries = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            return Ok(Json::Obj(entries));
        }
        loop {
            self.skip_ws();
            let key = self.parse_string()?;
            self.skip_ws();
            if self.peek() != Some(b':') {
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
                    return Ok(Json::Obj(entries));
                }
                _ => return Err(GltfError::InvalidJson("expected ',' or '}'".into())),
            }
        }
    }
}

// ============================================================================
// Binary helpers & glTF extraction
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
fn read_f32_le(bytes: &[u8], off: usize) -> f32 {
    f32::from_le_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]])
}

struct BufferViewInfo {
    byte_offset: usize,
    byte_length: usize,
    byte_stride: usize,
}

struct AccessorInfo {
    buffer_view: usize,
    byte_offset: usize,
    component_type: u32,
    count: usize,
    components: usize,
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
        "MAT4" => Ok(16),
        _ => Err(GltfError::InvalidAccessor(format!("unsupported accessor type {}", ty))),
    }
}

fn read_accessor_f32(
    bin: &[u8],
    views: &[BufferViewInfo],
    accessors: &[AccessorInfo],
    idx: usize,
    expected_comps: usize,
) -> Result<Vec<f32>, GltfError> {
    let acc = accessors.get(idx).ok_or_else(|| GltfError::InvalidAccessor("accessor OOB".into()))?;
    if acc.component_type != 5126 || acc.components != expected_comps {
        return Err(GltfError::InvalidAccessor(format!(
            "expected f32x{}, got ct={} comps={}",
            expected_comps, acc.component_type, acc.components
        )));
    }
    let bv = views.get(acc.buffer_view).ok_or_else(|| GltfError::InvalidAccessor("bufferView OOB".into()))?;
    let elem_size = expected_comps * 4;
    let stride = if bv.byte_stride > 0 { bv.byte_stride } else { elem_size };
    let base = bv.byte_offset + acc.byte_offset;
    let mut out = Vec::with_capacity(acc.count * expected_comps);
    for i in 0..acc.count {
        let off = base + i * stride;
        if off + elem_size > bin.len() {
            return Err(GltfError::InvalidAccessor("accessor read out of BIN bounds".into()));
        }
        for c in 0..expected_comps {
            out.push(read_f32_le(bin, off + c * 4));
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
    let bv = views.get(acc.buffer_view).ok_or_else(|| GltfError::InvalidAccessor("index bufferView OOB".into()))?;
    let comp_sz = component_size(acc.component_type)?;
    let stride = if bv.byte_stride > 0 { bv.byte_stride } else { comp_sz };
    let base = bv.byte_offset + acc.byte_offset;
    let mut out = Vec::with_capacity(acc.count);
    for i in 0..acc.count {
        let off = base + i * stride;
        if off + comp_sz > bin.len() {
            return Err(GltfError::InvalidAccessor("index read out of BIN bounds".into()));
        }
        let val = match acc.component_type {
            5121 => bin[off] as u32,
            5123 => read_u16_le(bin, off) as u32,
            5125 => read_u32_le(bin, off),
            _ => return Err(GltfError::InvalidAccessor("invalid index componentType".into())),
        };
        out.push(val);
    }
    Ok(out)
}

fn compute_smooth_normals(positions: &[f32], indices: &[u32]) -> Vec<f32> {
    let vcount = positions.len() / 3;
    let mut normals = vec![0.0f32; vcount * 3];
    for tri in indices.chunks_exact(3) {
        let i0 = tri[0] as usize;
        let i1 = tri[1] as usize;
        let i2 = tri[2] as usize;
        if i0 >= vcount || i1 >= vcount || i2 >= vcount {
            continue;
        }
        let p0 = Vec3::new(positions[i0 * 3], positions[i0 * 3 + 1], positions[i0 * 3 + 2]);
        let p1 = Vec3::new(positions[i1 * 3], positions[i1 * 3 + 1], positions[i1 * 3 + 2]);
        let p2 = Vec3::new(positions[i2 * 3], positions[i2 * 3 + 1], positions[i2 * 3 + 2]);
        let n = p1.sub(p0).cross(p2.sub(p0));
        for idx in [i0, i1, i2] {
            normals[idx * 3] += n.x;
            normals[idx * 3 + 1] += n.y;
            normals[idx * 3 + 2] += n.z;
        }
    }
    for v in 0..vcount {
        let n = Vec3::new(normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2]);
        let nn = if n.length_sq() > 1e-12 { n.normalize() } else { Vec3::new(0.0, 1.0, 0.0) };
        normals[v * 3] = nn.x;
        normals[v * 3 + 1] = nn.y;
        normals[v * 3 + 2] = nn.z;
    }
    normals
}

fn compute_tangents(positions: &[f32], normals: &[f32], uvs: &[f32], indices: &[u32]) -> Vec<f32> {
    let vcount = positions.len() / 3;
    let mut tan1 = vec![0.0f32; vcount * 3];
    let mut tan2 = vec![0.0f32; vcount * 3];

    if uvs.len() == vcount * 2 {
        for tri in indices.chunks_exact(3) {
            let i0 = tri[0] as usize;
            let i1 = tri[1] as usize;
            let i2 = tri[2] as usize;
            if i0 >= vcount || i1 >= vcount || i2 >= vcount {
                continue;
            }
            let p0 = Vec3::new(positions[i0 * 3], positions[i0 * 3 + 1], positions[i0 * 3 + 2]);
            let p1 = Vec3::new(positions[i1 * 3], positions[i1 * 3 + 1], positions[i1 * 3 + 2]);
            let p2 = Vec3::new(positions[i2 * 3], positions[i2 * 3 + 1], positions[i2 * 3 + 2]);
            let e1 = p1.sub(p0);
            let e2 = p2.sub(p0);

            let du1 = uvs[i1 * 2] - uvs[i0 * 2];
            let dv1 = uvs[i1 * 2 + 1] - uvs[i0 * 2 + 1];
            let du2 = uvs[i2 * 2] - uvs[i0 * 2];
            let dv2 = uvs[i2 * 2 + 1] - uvs[i0 * 2 + 1];
            let det = du1 * dv2 - du2 * dv1;
            if det.abs() < 1e-8 {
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
            for idx in [i0, i1, i2] {
                tan1[idx * 3] += sdir.x;
                tan1[idx * 3 + 1] += sdir.y;
                tan1[idx * 3 + 2] += sdir.z;
                tan2[idx * 3] += tdir.x;
                tan2[idx * 3 + 1] += tdir.y;
                tan2[idx * 3 + 2] += tdir.z;
            }
        }
    }

    let mut tangents = vec![0.0f32; vcount * 4];
    for v in 0..vcount {
        let n = Vec3::new(normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2]).normalize();
        let t = Vec3::new(tan1[v * 3], tan1[v * 3 + 1], tan1[v * 3 + 2]);
        let ortho = t.sub(n.scale(n.dot(t)));
        let (final_t, handedness) = if ortho.length_sq() > 1e-8 {
            let tn = ortho.normalize();
            let b = Vec3::new(tan2[v * 3], tan2[v * 3 + 1], tan2[v * 3 + 2]);
            let w = if n.cross(tn).dot(b) < 0.0 { -1.0 } else { 1.0 };
            (tn, w)
        } else {
            // Orthonormal fallback tangent perpendicular to normal
            let helper = if n.y.abs() < 0.99 { Vec3::new(0.0, 1.0, 0.0) } else { Vec3::new(1.0, 0.0, 0.0) };
            (helper.cross(n).normalize(), 1.0)
        };
        tangents[v * 4] = final_t.x;
        tangents[v * 4 + 1] = final_t.y;
        tangents[v * 4 + 2] = final_t.z;
        tangents[v * 4 + 3] = handedness;
    }
    tangents
}

fn compute_bounding_sphere(positions: &[f32]) -> [f32; 4] {
    if positions.len() < 3 {
        return [0.0, 0.0, 0.0, 0.0];
    }
    let mut min_x = f32::INFINITY;
    let mut min_y = f32::INFINITY;
    let mut min_z = f32::INFINITY;
    let mut max_x = f32::NEG_INFINITY;
    let mut max_y = f32::NEG_INFINITY;
    let mut max_z = f32::NEG_INFINITY;

    for p in positions.chunks_exact(3) {
        min_x = min_x.min(p[0]);
        min_y = min_y.min(p[1]);
        min_z = min_z.min(p[2]);
        max_x = max_x.max(p[0]);
        max_y = max_y.max(p[1]);
        max_z = max_z.max(p[2]);
    }
    let cx = (min_x + max_x) * 0.5;
    let cy = (min_y + max_y) * 0.5;
    let cz = (min_z + max_z) * 0.5;
    let mut max_r2 = 0.0f32;
    for p in positions.chunks_exact(3) {
        let dx = p[0] - cx;
        let dy = p[1] - cy;
        let dz = p[2] - cz;
        let r2 = dx * dx + dy * dy + dz * dz;
        if r2 > max_r2 {
            max_r2 = r2;
        }
    }
    [cx, cy, cz, max_r2.sqrt()]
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
    let declared_len = (read_u32_le(bytes, 8) as usize).min(bytes.len());

    let mut offset = 12usize;
    let mut json_slice: Option<&[u8]> = None;
    let mut bin_slice: &[u8] = &[];

    while offset + 8 <= declared_len {
        let chunk_len = read_u32_le(bytes, offset) as usize;
        let chunk_type = read_u32_le(bytes, offset + 4);
        offset += 8;
        if offset + chunk_len > declared_len {
            break;
        }
        let data = &bytes[offset..offset + chunk_len];
        match chunk_type {
            CHUNK_JSON if json_slice.is_none() => json_slice = Some(data),
            CHUNK_BIN if bin_slice.is_empty() => bin_slice = data,
            _ => {}
        }
        offset += chunk_len;
    }

    let json_bytes = json_slice.ok_or(GltfError::MissingJsonChunk)?;
    let root = JsonParser::new(json_bytes).parse_value()?;

    // 1. Parse bufferViews
    let mut buffer_views = Vec::new();
    if let Some(arr) = root.get("bufferViews").and_then(Json::as_arr) {
        for bv in arr {
            buffer_views.push(BufferViewInfo {
                byte_offset: bv.get("byteOffset").and_then(Json::as_usize).unwrap_or(0),
                byte_length: bv.get("byteLength").and_then(Json::as_usize).unwrap_or(0),
                byte_stride: bv.get("byteStride").and_then(Json::as_usize).unwrap_or(0),
            });
        }
    }

    // 2. Parse accessors
    let mut accessors = Vec::new();
    if let Some(arr) = root.get("accessors").and_then(Json::as_arr) {
        for acc in arr {
            let ty = acc.get("type").and_then(Json::as_str).unwrap_or("SCALAR");
            accessors.push(AccessorInfo {
                buffer_view: acc.get("bufferView").and_then(Json::as_usize).unwrap_or(0),
                byte_offset: acc.get("byteOffset").and_then(Json::as_usize).unwrap_or(0),
                component_type: acc.get("componentType").and_then(Json::as_u32).unwrap_or(5126),
                count: acc.get("count").and_then(Json::as_usize).unwrap_or(0),
                components: type_components(ty)?,
            });
        }
    }

    // 3. Parse images
    let mut images = Vec::new();
    if let Some(arr) = root.get("images").and_then(Json::as_arr) {
        for img in arr {
            let mime = img.get("mimeType").and_then(Json::as_str).unwrap_or("image/png").to_string();
            let data = if let Some(bv_idx) = img.get("bufferView").and_then(Json::as_usize) {
                if let Some(bv) = buffer_views.get(bv_idx) {
                    let end = (bv.byte_offset + bv.byte_length).min(bin_slice.len());
                    if bv.byte_offset <= end {
                        bin_slice[bv.byte_offset..end].to_vec()
                    } else {
                        Vec::new()
                    }
                } else {
                    Vec::new()
                }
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

    // 5. Parse materials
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

            let base_color_image = resolve_tex(pbr.and_then(|p| p.get("baseColorTexture")));
            let metallic_roughness_image = resolve_tex(pbr.and_then(|p| p.get("metallicRoughnessTexture")));
            let normal_image = resolve_tex(mat.get("normalTexture"));

            materials.push(ParsedMaterial {
                base_color,
                metallic,
                roughness,
                emissive,
                base_color_image,
                normal_image,
                metallic_roughness_image,
            });
        }
    }

    // 6. Parse meshes & primitives into interleaved 48-byte GPU format
    let mut primitives = Vec::new();
    let mut mesh_prim_ranges: Vec<(u32, u32)> = Vec::new();
    if let Some(meshes) = root.get("meshes").and_then(Json::as_arr) {
        for mesh in meshes {
            let start = primitives.len() as u32;
            if let Some(prims) = mesh.get("primitives").and_then(Json::as_arr) {
                for prim in prims {
                    let Some(attrs) = prim.get("attributes") else { continue };
                    let Some(pos_idx) = attrs.get("POSITION").and_then(Json::as_usize) else { continue };
                    let positions = read_accessor_f32(bin_slice, &buffer_views, &accessors, pos_idx, 3)?;
                    let vcount = positions.len() / 3;
                    if vcount == 0 {
                        continue;
                    }

                    let indices = if let Some(idx_acc) = prim.get("indices").and_then(Json::as_usize) {
                        read_accessor_indices(bin_slice, &buffer_views, &accessors, idx_acc)?
                    } else {
                        (0..vcount as u32).collect()
                    };

                    let normals = if let Some(n_idx) = attrs.get("NORMAL").and_then(Json::as_usize) {
                        read_accessor_f32(bin_slice, &buffer_views, &accessors, n_idx, 3)?
                    } else {
                        compute_smooth_normals(&positions, &indices)
                    };

                    let uvs = if let Some(uv_idx) = attrs.get("TEXCOORD_0").and_then(Json::as_usize) {
                        read_accessor_f32(bin_slice, &buffer_views, &accessors, uv_idx, 2)?
                    } else {
                        vec![0.0f32; vcount * 2]
                    };

                    let tangents = if let Some(t_idx) = attrs.get("TANGENT").and_then(Json::as_usize) {
                        read_accessor_f32(bin_slice, &buffer_views, &accessors, t_idx, 4)?
                    } else {
                        compute_tangents(&positions, &normals, &uvs, &indices)
                    };

                    let bounds = compute_bounding_sphere(&positions);
                    let mut vertices = Vec::with_capacity(vcount * 12);
                    for v in 0..vcount {
                        vertices.push(positions[v * 3]);
                        vertices.push(positions[v * 3 + 1]);
                        vertices.push(positions[v * 3 + 2]);
                        vertices.push(normals[v * 3]);
                        vertices.push(normals[v * 3 + 1]);
                        vertices.push(normals[v * 3 + 2]);
                        vertices.push(uvs[v * 2]);
                        vertices.push(uvs[v * 2 + 1]);
                        vertices.push(tangents[v * 4]);
                        vertices.push(tangents[v * 4 + 1]);
                        vertices.push(tangents[v * 4 + 2]);
                        vertices.push(tangents[v * 4 + 3]);
                    }

                    let material_index = prim
                        .get("material")
                        .and_then(Json::as_usize)
                        .map(|m| m as i32)
                        .unwrap_or(-1);

                    primitives.push(ParsedPrimitive {
                        vertices,
                        indices,
                        bounds,
                        material_index,
                    });
                }
            }
            let count = (primitives.len() as u32) - start;
            mesh_prim_ranges.push((start, count));
        }
    }

    // 7. Parse node hierarchy
    let mut nodes = Vec::new();
    if let Some(node_arr) = root.get("nodes").and_then(Json::as_arr) {
        let n_len = node_arr.len();
        let mut parents = vec![-1i32; n_len];
        for (i, n) in node_arr.iter().enumerate() {
            if let Some(children) = n.get("children").and_then(Json::as_arr) {
                for ch in children {
                    if let Some(c_idx) = ch.as_usize() {
                        if c_idx < n_len {
                            parents[c_idx] = i as i32;
                        }
                    }
                }
            }
        }

        for (i, n) in node_arr.iter().enumerate() {
            let (translation, rotation, scale) = if let Some(mat_arr) = n.get("matrix").and_then(Json::as_arr) {
                let mut m = [0.0f32; 16];
                for k in 0..16.min(mat_arr.len()) {
                    m[k] = mat_arr[k].as_f32().unwrap_or(0.0);
                }
                let (p, r, s) = Mat4(m).decompose_trs();
                ([p.x, p.y, p.z], [r.x, r.y, r.z, r.w], [s.x, s.y, s.z])
            } else {
                let mut t = [0.0f32; 3];
                if let Some(arr) = n.get("translation").and_then(Json::as_arr) {
                    for k in 0..3.min(arr.len()) { t[k] = arr[k].as_f32().unwrap_or(0.0); }
                }
                let mut r = [0.0f32, 0.0, 0.0, 1.0];
                if let Some(arr) = n.get("rotation").and_then(Json::as_arr) {
                    for k in 0..4.min(arr.len()) { r[k] = arr[k].as_f32().unwrap_or(r[k]); }
                }
                let mut s = [1.0f32; 3];
                if let Some(arr) = n.get("scale").and_then(Json::as_arr) {
                    for k in 0..3.min(arr.len()) { s[k] = arr[k].as_f32().unwrap_or(1.0); }
                }
                (t, r, s)
            };

            let (primitive_start, primitive_count) = n
                .get("mesh")
                .and_then(Json::as_usize)
                .and_then(|mi| mesh_prim_ranges.get(mi).copied())
                .unwrap_or((0, 0));

            nodes.push(ParsedNode {
                parent: parents[i],
                primitive_start,
                primitive_count,
                translation,
                rotation,
                scale,
            });
        }
    }

    Ok(ParsedGlb {
        primitives,
        materials,
        images,
        nodes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_test_glb(json_str: &str, bin: &[u8]) -> Vec<u8> {
        let mut json_bytes = json_str.as_bytes().to_vec();
        while json_bytes.len() % 4 != 0 {
            json_bytes.push(b' ');
        }
        let mut bin_bytes = bin.to_vec();
        while bin_bytes.len() % 4 != 0 {
            bin_bytes.push(0);
        }
        let total_len = 12 + 8 + json_bytes.len() + if bin_bytes.is_empty() { 0 } else { 8 + bin_bytes.len() };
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

    #[test]
    fn rejects_invalid_header() {
        assert_eq!(parse_glb(&[0, 1, 2]).unwrap_err(), GltfError::TooShort);
        assert_eq!(parse_glb(&[0u8; 20]).unwrap_err(), GltfError::InvalidMagic);
    }

    #[test]
    fn parses_indexed_mesh_auto_normals_pbr_material_image_and_hierarchy() {
        let mut bin = Vec::new();
        let positions: [f32; 9] = [0.0, 0.0, 0.0, 2.0, 0.0, 0.0, 0.0, 2.0, 0.0];
        for f in positions {
            bin.extend_from_slice(&f.to_le_bytes());
        }
        let indices_offset = bin.len();
        for idx in [0u16, 1, 2] {
            bin.extend_from_slice(&idx.to_le_bytes());
        }
        while bin.len() % 4 != 0 { bin.push(0); }
        let img_offset = bin.len();
        let fake_png = [0x89u8, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        bin.extend_from_slice(&fake_png);

        let json = format!(r#"{{
            "asset": {{ "version": "2.0" }},
            "scenes": [{{ "nodes": [0] }}],
            "nodes": [
                {{ "translation": [1.0, 2.0, 3.0], "children": [1] }},
                {{ "mesh": 0, "scale": [2.0, 2.0, 2.0] }}
            ],
            "materials": [{{
                "pbrMetallicRoughness": {{
                    "baseColorFactor": [0.8, 0.4, 0.2, 1.0],
                    "metallicFactor": 0.9,
                    "roughnessFactor": 0.25,
                    "baseColorTexture": {{ "index": 0 }}
                }},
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
        }}"#, bin.len(), indices_offset, img_offset);

        let glb = build_test_glb(&json, &bin);
        let parsed = parse_glb(&glb).expect("GLB should parse");

        assert_eq!(parsed.primitives.len(), 1);
        let prim = &parsed.primitives[0];
        assert_eq!(prim.vertices.len(), 3 * 12);
        assert_eq!(prim.indices, vec![0, 1, 2]);
        assert_eq!(prim.material_index, 0);
        assert!((prim.vertices[3] - 0.0).abs() < 1e-4);
        assert!((prim.vertices[4] - 0.0).abs() < 1e-4);
        assert!((prim.vertices[5] - 1.0).abs() < 1e-4);
        assert!(prim.bounds[3] > 1.0);

        assert_eq!(parsed.materials.len(), 1);
        assert!((parsed.materials[0].metallic - 0.9).abs() < 1e-5);
        assert_eq!(parsed.materials[0].base_color_image, 0);

        assert_eq!(parsed.images.len(), 1);
        assert_eq!(parsed.images[0].data, fake_png);
        assert_eq!(parsed.images[0].mime_type, "image/png");

        assert_eq!(parsed.nodes.len(), 2);
        assert_eq!(parsed.nodes[0].parent, -1);
        assert_eq!(parsed.nodes[0].translation, [1.0, 2.0, 3.0]);
        assert_eq!(parsed.nodes[1].parent, 0);
        assert_eq!(parsed.nodes[1].primitive_count, 1);
        assert_eq!(parsed.nodes[1].scale, [2.0, 2.0, 2.0]);
    }

    #[test]
    fn parses_matrix_node_and_non_indexed_interleaved_mesh() {
        // Interleaved stride 20 bytes: pos(12) + uv(8) for 3 vertices
        let mut bin = Vec::new();
        let verts: [([f32; 3], [f32; 2]); 3] = [
            ([0.0, 0.0, 0.0], [0.0, 0.0]),
            ([1.0, 0.0, 0.0], [1.0, 0.0]),
            ([0.0, 1.0, 0.0], [0.0, 1.0]),
        ];
        for (p, uv) in verts {
            for f in p { bin.extend_from_slice(&f.to_le_bytes()); }
            for f in uv { bin.extend_from_slice(&f.to_le_bytes()); }
        }
        let json = format!(r#"{{
            "asset": {{ "version": "2.0" }},
            "nodes": [
                {{ "mesh": 0, "matrix": [2,0,0,0, 0,2,0,0, 0,0,2,0, 5,6,7,1] }},
                {{ "mesh": 0, "translation": [-1, 0, 0] }}
            ],
            "meshes": [{{
                "primitives": [{{
                    "attributes": {{ "POSITION": 0, "TEXCOORD_0": 1 }}
                }}]
            }}],
            "buffers": [{{ "byteLength": {} }}],
            "bufferViews": [
                {{ "buffer": 0, "byteOffset": 0, "byteLength": {}, "byteStride": 20 }}
            ],
            "accessors": [
                {{ "bufferView": 0, "byteOffset": 0, "componentType": 5126, "count": 3, "type": "VEC3" }},
                {{ "bufferView": 0, "byteOffset": 12, "componentType": 5126, "count": 3, "type": "VEC2" }}
            ]
        }}"#, bin.len(), bin.len());

        let glb = build_test_glb(&json, &bin);
        let parsed = parse_glb(&glb).expect("interleaved GLB should parse");
        assert_eq!(parsed.primitives.len(), 1);
        assert_eq!(parsed.primitives[0].indices, vec![0, 1, 2]);
        assert_eq!(parsed.nodes.len(), 2);
        assert!((parsed.nodes[0].translation[0] - 5.0).abs() < 1e-4);
        assert!((parsed.nodes[0].scale[0] - 2.0).abs() < 1e-4);
        // Both nodes share primitive 0 without duplicating mesh geometry
        assert_eq!(parsed.nodes[0].primitive_start, 0);
        assert_eq!(parsed.nodes[1].primitive_start, 0);
    }
}
