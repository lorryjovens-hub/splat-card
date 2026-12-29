import { describe, expect, it } from 'vitest';
import { xrCameraFromView } from '../src/viewer';

/** column-major WebXR 矩阵（4x4） */
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
// 标准透视：fov 90°（P[0]=P[5]=1），原点相机
const PERSP = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, -1, 0, 0, -0.1, 0];

describe('xrCameraFromView', () => {
  it('derives camera basis and focal/center for a symmetric frustum', () => {
    const cam = xrCameraFromView(IDENTITY, PERSP, 1000, 1000, [0, 0, 0]);
    expect(cam.origin).toEqual([0, 0, 0]);
    expect(cam.right).toEqual([1, 0, 0]);
    expect(cam.up).toEqual([0, 1, 0]);
    // WebXR 相机看 -z；本渲染器约定 forward 指向 +z 方向（相机空间）
    expect(cam.forward[0]).toBeCloseTo(0);
    expect(cam.forward[1]).toBeCloseTo(0);
    expect(cam.forward[2]).toBeCloseTo(-1);
    expect(cam.focalX).toBeCloseTo(500);
    expect(cam.focalY).toBeCloseTo(500);
    expect(cam.centerX).toBeCloseTo(500);
    expect(cam.centerY).toBeCloseTo(500);
  });

  it('handles asymmetric (off-axis) projections', () => {
    const P = [...PERSP];
    P[8] = 0.1; // 水平主点偏移
    P[9] = 0.2; // 垂直主点偏移
    const cam = xrCameraFromView(IDENTITY, P, 1000, 800, [0, 0, 0]);
    expect(cam.centerX).toBeCloseTo(500 - 0.1 * 500);
    expect(cam.centerY).toBeCloseTo(400 + 0.2 * 400);
  });

  it('applies the scene offset by shifting the effective camera origin', () => {
    // 相机在 (0, 1.6, 0)，场景推到前方 1.6m（z=-1.6）
    const M = [...IDENTITY];
    M[13] = 1.6;
    const cam = xrCameraFromView(M, PERSP, 1000, 1000, [0, 0, -1.6]);
    expect(cam.origin[1]).toBeCloseTo(1.6);
    expect(cam.origin[2]).toBeCloseTo(1.6);
  });
});
