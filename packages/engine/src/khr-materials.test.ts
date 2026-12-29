import { describe, expect, it } from 'vitest';
import {
  MAT_FLAG_UNLIT,
  MATERIAL_FLOATS,
  MaterialTable,
  computeBeerLambertAttenuation,
  computeDispersionIors,
  dielectricF0FromIor,
  normalizeIor,
} from './scene/material.js';
import { PBR_SKINNED_WGSL, PBR_UNTEXTURED_WGSL, PBR_WGSL } from './renderer/shaders.js';
import { WasmWorld } from './wasm/kernel.js';
import { loadBaryWasm } from './wasm/loader.js';
import * as THREE from './compat/three.js';

function buildSyntheticKhrGlb(): Uint8Array {
  const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const binRaw = new Uint8Array(pos.buffer);
  const binPad = (4 - (binRaw.byteLength % 4)) % 4;
  const bin = new Uint8Array(binRaw.byteLength + binPad);
  bin.set(binRaw);

  const jsonObj = {
    asset: { version: '2.0' },
    extensionsUsed: [
      'KHR_materials_emissive_strength',
      'KHR_materials_ior',
      'KHR_materials_unlit',
      'KHR_materials_clearcoat',
      'KHR_materials_sheen',
      'KHR_materials_specular',
      'KHR_materials_iridescence',
      'KHR_materials_anisotropy',
      'KHR_materials_transmission',
      'KHR_materials_volume',
      'KHR_materials_dispersion',
    ],
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: binRaw.byteLength }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
    materials: [
      {
        name: 'HDRNeonDiamond',
        pbrMetallicRoughness: {
          baseColorFactor: [0.95, 0.98, 1.0, 1.0],
          metallicFactor: 0.0,
          roughnessFactor: 0.06,
        },
        emissiveFactor: [0.25, 0.75, 1.0],
        extensions: {
          KHR_materials_emissive_strength: { emissiveStrength: 15.0 },
          KHR_materials_ior: { ior: 2.417 },
          KHR_materials_clearcoat: { clearcoatFactor: 0.85, clearcoatRoughnessFactor: 0.07 },
          KHR_materials_sheen: { sheenColorFactor: [0.85, 0.35, 0.9], sheenRoughnessFactor: 0.38 },
          KHR_materials_specular: { specularFactor: 0.62, specularColorFactor: [1.0, 0.55, 0.25] },
          KHR_materials_iridescence: {
            iridescenceFactor: 0.9,
            iridescenceIor: 1.55,
            iridescenceThicknessMinimum: 120.0,
            iridescenceThicknessMaximum: 480.0,
          },
          KHR_materials_anisotropy: {
            anisotropyStrength: 0.72,
            anisotropyRotation: 0.65,
          },
          KHR_materials_transmission: {
            transmissionFactor: 0.88,
          },
          KHR_materials_volume: {
            thicknessFactor: 1.4,
            attenuationDistance: 0.7,
            attenuationColor: [0.2, 0.85, 0.5],
          },
          KHR_materials_dispersion: {
            dispersion: 0.45,
          },
        },
      },
      {
        name: 'UnlitSignZeroF0',
        pbrMetallicRoughness: { baseColorFactor: [1.0, 0.5, 0.0, 1.0] },
        extensions: {
          KHR_materials_ior: { ior: 0.0 },
          KHR_materials_unlit: {},
        },
      },
      {
        name: 'DefaultStandard',
        pbrMetallicRoughness: { baseColorFactor: [0.6, 0.6, 0.6, 1.0] },
      },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    nodes: [{ mesh: 0 }],
    scenes: [{ nodes: [0] }],
    scene: 0,
  };

  const jsonRaw = new TextEncoder().encode(JSON.stringify(jsonObj));
  const jsonPad = (4 - (jsonRaw.byteLength % 4)) % 4;
  const jsonBytes = new Uint8Array(jsonRaw.byteLength + jsonPad);
  jsonBytes.set(jsonRaw);
  jsonBytes.fill(0x20, jsonRaw.byteLength);

  const totalLen = 12 + 8 + jsonBytes.byteLength + 8 + bin.byteLength;
  const out = new Uint8Array(totalLen);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, totalLen, true);
  dv.setUint32(12, jsonBytes.byteLength, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  const binOff = 20 + jsonBytes.byteLength;
  dv.setUint32(binOff, bin.byteLength, true);
  dv.setUint32(binOff + 4, 0x004e4942, true);
  out.set(bin, binOff + 8);
  return out;
}

describe('glTF 2.0 KHR_materials_emissive_strength, KHR_materials_ior & KHR_materials_unlit (v2.4.2)', () => {
  it('computes physical dielectric F0 from IOR matching Khronos KHR_materials_ior', () => {
    expect(dielectricF0FromIor(1.5)).toBeCloseTo(0.04, 6);
    expect(dielectricF0FromIor(0.0)).toBe(0.0);
    expect(dielectricF0FromIor(1.0)).toBe(0.0);
    expect(dielectricF0FromIor(1.333)).toBeCloseTo(0.02037, 4); // Water
    expect(dielectricF0FromIor(2.417)).toBeCloseTo(0.17197, 4); // Diamond
    expect(normalizeIor(undefined)).toBe(1.5);
    expect(normalizeIor(-1)).toBe(0.0);
    expect(normalizeIor(0.5)).toBe(1.0);
  });

  it('packs ior, emissiveStrength, and unlit flag into MaterialTable with backward-compatible offsets', () => {
    const table = new MaterialTable();
    const id = table.register({
      baseColor: [0.8, 0.9, 1.0, 1.0],
      emissive: [0.2, 0.5, 1.0],
      emissiveStrength: 9.5,
      ior: 2.1,
      unlit: true,
      doubleSided: true,
    });

    const data = table.dataView();
    expect(MATERIAL_FLOATS).toBe(44);
    expect(data[id * MATERIAL_FLOATS + 14]).toBe(1.0); // doubleSided preserved at offset 14
    expect(data[id * MATERIAL_FLOATS + 16]).toBeCloseTo(2.1, 5);
    expect(data[id * MATERIAL_FLOATS + 17]).toBeCloseTo(9.5, 5);
    expect((data[id * MATERIAL_FLOATS + 6] | 0) & MAT_FLAG_UNLIT).toBe(MAT_FLAG_UNLIT);
    expect(table.iorOf(id)).toBeCloseTo(2.1, 5);
    expect(table.emissiveStrengthOf(id)).toBeCloseTo(9.5, 5);
    expect(table.isUnlit(id)).toBe(true);

    table.update(id, {
      ior: 0.0,
      emissiveStrength: 2.0,
      unlit: false,
      sheenColor: [0.85, 0.6, 0.95],
      sheenRoughness: 0.42,
      specularFactor: 0.65,
      specularColor: [1.0, 0.45, 0.2],
      iridescence: 0.85,
      iridescenceIor: 1.65,
      iridescenceThickness: 460,
      anisotropy: 0.74,
      anisotropyRotation: 0.85,
      transmission: 0.91,
      thicknessFactor: 1.5,
      attenuationDistance: 0.75,
      attenuationColor: [0.15, 0.82, 0.45],
      dispersion: 0.52,
    });
    expect(table.iorOf(id)).toBe(0.0);
    expect(table.emissiveStrengthOf(id)).toBeCloseTo(2.0, 5);
    expect(table.isUnlit(id)).toBe(false);
    expect(table.sheenColorOf(id)[0]).toBeCloseTo(0.85, 5);
    expect(table.sheenColorOf(id)[2]).toBeCloseTo(0.95, 5);
    expect(table.sheenRoughnessOf(id)).toBeCloseTo(0.42, 5);
    expect(table.specularFactorOf(id)).toBeCloseTo(0.65, 5);
    expect(table.specularColorOf(id)[1]).toBeCloseTo(0.45, 5);
    expect(table.iridescenceOf(id)).toBeCloseTo(0.85, 5);
    expect(table.iridescenceIorOf(id)).toBeCloseTo(1.65, 5);
    expect(table.iridescenceThicknessOf(id)).toBeCloseTo(460, 4);
    expect(table.anisotropyOf(id)).toBeCloseTo(0.74, 5);
    expect(table.anisotropyRotationOf(id)).toBeCloseTo(0.85, 5);
    expect(table.transmissionOf(id)).toBeCloseTo(0.91, 5);
    expect(table.thicknessOf(id)).toBeCloseTo(1.5, 5);
    expect(table.attenuationDistanceOf(id)).toBeCloseTo(0.75, 5);
    expect(table.attenuationColorOf(id)[1]).toBeCloseTo(0.82, 5);
    expect(table.dispersionOf(id)).toBeCloseTo(0.52, 5);
    expect(table.dataView()[id * MATERIAL_FLOATS + 35]).toBeCloseTo(0.52, 5); // dispersion in anisotropyParams.w
    expect(table.dataView()[id * MATERIAL_FLOATS + 39]).toBeCloseTo(2.0, 5); // opticalDepth = 1.5 / 0.75

    // Verify exact Khronos KHR_materials_dispersion RGB IOR spread (iorR < iorG < iorB)
    const [iorR, iorG, iorB] = computeDispersionIors(2.417, 0.45);
    expect(iorG).toBeCloseTo(2.417, 5);
    expect(iorR).toBeLessThan(iorG);
    expect(iorB).toBeGreaterThan(iorG);
    expect(iorB - iorG).toBeCloseTo(iorG - iorR, 5);
    expect(computeDispersionIors(1.5, 0)).toEqual([1.5, 1.5, 1.5]);

    // Verify exact Khronos Beer-Lambert law T = c^(thickness / attenuationDistance)
    const beer = computeBeerLambertAttenuation([0.25, 0.5, 1.0], 1.5, 0.75);
    expect(beer[0]).toBeCloseTo(0.0625, 5);
    expect(beer[1]).toBeCloseTo(0.25, 5);
    expect(beer[2]).toBeCloseTo(1.0, 5);
    expect(computeBeerLambertAttenuation([0.2, 0.4, 0.8], 0.0, 0.5)).toEqual([1, 1, 1]);
  });

  it('forwards MeshPhysicalMaterial.ior, clearcoat, sheen, specular & MeshBasicMaterial unlit in bary/three compat layer', () => {
    const diamond = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      ior: 2.42,
      roughness: 0.05,
      clearcoat: 0.9,
      clearcoatRoughness: 0.08,
      sheen: 0.5,
      sheenColor: 0xff80ff,
      sheenRoughness: 0.35,
      specularIntensity: 0.7,
      specularColor: 0xffaa66,
      iridescence: 0.9,
      iridescenceIOR: 1.5,
      iridescenceThicknessRange: [150, 520],
      anisotropy: 0.8,
      anisotropyRotation: 1.1,
      transmission: 0.95,
      thickness: 1.2,
      attenuationDistance: 0.6,
      attenuationColor: 0x33dd77,
      dispersion: 0.48,
    });
    const dDesc = diamond.toBaryDescriptor();
    expect(dDesc.ior).toBeCloseTo(2.42, 5);
    expect(dDesc.clearcoat).toBeCloseTo(0.9, 5);
    expect(dDesc.clearcoatRoughness).toBeCloseTo(0.08, 5);
    expect(dDesc.sheenRoughness).toBeCloseTo(0.35, 5);
    expect(dDesc.specularFactor).toBeCloseTo(0.7, 5);
    expect(dDesc.specularColor[0]).toBeGreaterThan(0.9);
    expect(dDesc.iridescence).toBeCloseTo(0.9, 5);
    expect(dDesc.iridescenceIor).toBeCloseTo(1.5, 5);
    expect(dDesc.iridescenceThickness).toBeCloseTo(520, 4);
    expect(dDesc.anisotropy).toBeCloseTo(0.8, 5);
    expect(dDesc.anisotropyRotation).toBeCloseTo(1.1, 5);
    expect(dDesc.transmission).toBeCloseTo(0.95, 5);
    expect(dDesc.thicknessFactor).toBeCloseTo(1.2, 5);
    expect(dDesc.attenuationDistance).toBeCloseTo(0.6, 5);
    expect(dDesc.attenuationColor[1]).toBeGreaterThan(0.7);
    expect(dDesc.dispersion).toBeCloseTo(0.48, 5);

    const sign = new THREE.MeshBasicMaterial({ color: 0x00ffaa, side: THREE.DoubleSide });
    const signDesc = sign.toBaryDescriptor();
    expect(signDesc.unlit).toBe(true);
    expect(signDesc.doubleSided).toBe(true);
  });

  it('parses all three KHR extensions end-to-end through the Rust WASM GLB kernel', async () => {
    const module = await loadBaryWasm();
    const world = new WasmWorld(module, 16);
    try {
      const parsed = world.parseGLB(buildSyntheticKhrGlb(), false);
      expect(parsed.materials.length).toBe(3);

      expect(parsed.materials[0].emissiveStrength).toBeCloseTo(15.0, 4);
      expect(parsed.materials[0].ior).toBeCloseTo(2.417, 4);
      expect(parsed.materials[0].unlit).toBe(false);
      expect(parsed.materials[0].clearcoat).toBeCloseTo(0.85, 4);
      expect(parsed.materials[0].clearcoatRoughness).toBeCloseTo(0.07, 4);
      expect(parsed.materials[0].sheenColor[0]).toBeCloseTo(0.85, 4);
      expect(parsed.materials[0].sheenColor[1]).toBeCloseTo(0.35, 4);
      expect(parsed.materials[0].sheenColor[2]).toBeCloseTo(0.9, 4);
      expect(parsed.materials[0].sheenRoughness).toBeCloseTo(0.38, 4);
      expect(parsed.materials[0].specularFactor).toBeCloseTo(0.62, 4);
      expect(parsed.materials[0].specularColor[0]).toBeCloseTo(1.0, 4);
      expect(parsed.materials[0].specularColor[1]).toBeCloseTo(0.55, 4);
      expect(parsed.materials[0].specularColor[2]).toBeCloseTo(0.25, 4);
      expect(parsed.materials[0].iridescence).toBeCloseTo(0.9, 4);
      expect(parsed.materials[0].iridescenceIor).toBeCloseTo(1.55, 4);
      expect(parsed.materials[0].iridescenceThickness).toBeCloseTo(480.0, 3);
      expect(parsed.materials[0].anisotropy).toBeCloseTo(0.72, 4);
      expect(parsed.materials[0].anisotropyRotation).toBeCloseTo(0.65, 4);
      expect(parsed.materials[0].transmission).toBeCloseTo(0.88, 4);
      expect(parsed.materials[0].thicknessFactor).toBeCloseTo(1.4, 4);
      expect(parsed.materials[0].attenuationDistance).toBeCloseTo(0.7, 4);
      expect(parsed.materials[0].attenuationColor[0]).toBeCloseTo(0.2, 4);
      expect(parsed.materials[0].attenuationColor[1]).toBeCloseTo(0.85, 4);
      expect(parsed.materials[0].attenuationColor[2]).toBeCloseTo(0.5, 4);
      expect(parsed.materials[0].dispersion).toBeCloseTo(0.45, 4);

      expect(parsed.materials[1].emissiveStrength).toBeCloseTo(1.0, 4);
      expect(parsed.materials[1].ior).toBeCloseTo(0.0, 4);
      expect(parsed.materials[1].unlit).toBe(true);
      expect(parsed.materials[1].clearcoat).toBeCloseTo(0.0, 4);
      expect(parsed.materials[1].specularFactor).toBeCloseTo(1.0, 4);
      expect(parsed.materials[1].specularColor).toEqual([1, 1, 1]);

      expect(parsed.materials[2].emissiveStrength).toBeCloseTo(1.0, 4);
      expect(parsed.materials[2].ior).toBeCloseTo(1.5, 4);
      expect(parsed.materials[2].unlit).toBe(false);
      expect(parsed.materials[2].clearcoat).toBeCloseTo(0.0, 4);
      expect(parsed.materials[2].specularFactor).toBeCloseTo(1.0, 4);
      expect(parsed.materials[2].specularColor).toEqual([1, 1, 1]);
    } finally {
      world.dispose();
    }
  });

  it('embeds multi-scatter GGX, Charlie sheen, KHR specular F90, dielectricF0FromIor, clearcoat BRDF/IBL, and unlit bypass across all WebGPU PBR shaders', () => {
    for (const src of [PBR_UNTEXTURED_WGSL, PBR_WGSL, PBR_SKINNED_WGSL]) {
      expect(src).toContain('extParams: vec4<f32>');
      expect(src).toContain('sheenParams: vec4<f32>');
      expect(src).toContain('specularParams: vec4<f32>');
      expect(src).toContain('iridescenceParams: vec4<f32>');
      expect(src).toContain('anisotropyParams: vec4<f32>');
      expect(src).toContain('volumeParams: vec4<f32>');
      expect(src).toContain('sssParams: vec4<f32>');
      expect(src).toContain('fn evaluateSubsurface(');
      expect(src).toContain('fn distributionGGXAniso(');
      expect(src).toContain('fn visibilityGGXAniso(');
      expect(src).toContain('fn anisoBentReflect(');
      expect(src).toContain('let refractDir = refract(-V, N, 1.0 / baseIor);');
      expect(src).toContain('let halfSpread = (baseIor - 1.0) * 0.025 * disp;');
      expect(src).toContain('fn evalIridSensitivity(');
      expect(src).toContain('fn evalIridescence(');
      expect(src).toContain('fn fresnelSchlickF90(');
      expect(src).toContain('fn ggxMultiscatterComp(');
      expect(src).toContain('fn evaluateSheenBRDF(');
      expect(src).toContain('fn charlieSheenAlbedo(');
      expect(src).toContain('let FmsEms = Fms * Ems;');
      expect(src).toContain('fn dielectricF0FromIor(ior: f32) -> f32');
      expect(src).toContain('fn evaluateClearcoatBRDF');
      expect(src).toContain('coatAtten');
      expect(src).toContain('mat.extParams.y');
      expect(src).toContain('isUnlit');
    }
  });

  it('packs subsurface scattering (weight, color, mfp radius) into MaterialTable and round-trips through BarySceneIR v1 (v2.4.72)', async () => {
    const mats = new MaterialTable();
    const waxId = mats.register({
      baseColor: [0.9, 0.85, 0.8, 1],
      roughness: 0.35,
      subsurface: 0.85,
      subsurfaceColor: [1.0, 0.3, 0.15],
      subsurfaceRadius: [1.0, 0.4, 0.2],
    });
    expect(mats.subsurfaceOf(waxId)).toBeCloseTo(0.85, 5);
    expect(mats.subsurfaceColorOf(waxId)[1]).toBeCloseTo(0.3, 5);
    expect(mats.subsurfaceRadiusOf(waxId)[2]).toBeCloseTo(0.2, 5);
    const data = mats.dataView();
    const o = waxId * MATERIAL_FLOATS;
    // Normalized MFP-weighted RGB in offsets 40..42, weight in offset 43
    expect(data[o + 40]).toBeCloseTo(1.0, 5);
    expect(data[o + 41]).toBeCloseTo(0.3 * 0.4, 5);
    expect(data[o + 42]).toBeCloseTo(0.15 * 0.2, 5);
    expect(data[o + 43]).toBeCloseTo(0.85, 5);

    // Live update mutation updates normalized MFP channels cleanly
    mats.update(waxId, { subsurface: 0.5, subsurfaceRadius: [0.5, 1.0, 0.25] });
    expect(mats.subsurfaceOf(waxId)).toBeCloseTo(0.5, 5);
    expect(data[o + 40]).toBeCloseTo(1.0 * 0.5, 5);
    expect(data[o + 41]).toBeCloseTo(0.3 * 1.0, 5);
    expect(data[o + 43]).toBeCloseTo(0.5, 5);
  });
});
