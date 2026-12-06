# -*- coding: utf-8 -*-
"""绿幕 → 透明（本地简化版素材链 step02 + step03）

按上游 dsh-pet 素材链的口径：
  1. 绿幕抠像（亮度归一化的「绿余量」判定 + 去溢色），保留软边；
  2. 归一化：统一缩放/偏移，让站立姿态对齐包内既有动画（头 ~17.5%、脚 ~91%）；
  3. 输出 RGBA 帧序列，交给 ffmpeg 编码 VP9-alpha webm。

每段视频的绿幕色值不固定（实测有 #9CE08B / #81C479 等多种），
所以底色按四边条带的中位数自动取值，不写死。

用法：python 抠像.py 源视频.mp4 帧目录
"""
import sys
import os
import numpy as np
import imageio.v3 as iio
from PIL import Image

# 归一化参数（按 dsh-pet 包内既有动画实测：头 17.5%、脚 91%、高 ~72.5%）
SCALE = 0.916
SHIFT_X = 54.0
SHIFT_Y = 53.0


def detect_bg(rgb):
    """四边条带的中位数当底色：绿幕是纯色块，边框一定全是它。"""
    h, w = rgb.shape[0], rgb.shape[1]
    b = max(2, min(h, w) // 40)
    strips = [rgb[:b, :, :].reshape(-1, 3), rgb[-b:, :, :].reshape(-1, 3),
              rgb[:, :b, :].reshape(-1, 3), rgb[:, -b:, :].reshape(-1, 3)]
    return np.median(np.concatenate(strips, axis=0), axis=0)


def key_frame(rgb, bg):
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    hi = np.maximum(r, b)                       # 逐像素取 r/b 较大者
    k = (g - hi) / np.maximum(g, 1.0)           # 绿余量（亮度归一化）
    a = 1.0 - np.clip((k - 0.04) / 0.16, 0.0, 1.0)

    # 离底色越远的像素越不可能属于背景；只有贴近底色的才允许被抠掉，
    # 防止浅色围裙 / 白床单 / 肤色被误判成背景。
    dist = np.sqrt(((rgb[..., 0] - bg[0]) ** 2 + (rgb[..., 1] - bg[1]) ** 2 +
                    (rgb[..., 2] - bg[2]) ** 2) / 3.0) / 255.0
    soft = np.clip((dist - 0.06) / 0.22, 0.0, 1.0)
    a = np.where(dist < 0.06, 0.0, np.maximum(a, soft))

    # 去溢色：绿通道不得超过 r/b 较亮者太多，软边处统一压回
    spill = np.maximum(g - (hi + 6.0), 0.0)
    g = g - spill

    out = np.stack([r, g, b, a * 255.0], axis=-1)
    return np.clip(out, 0, 255).astype(np.uint8)


def main():
    src, out_dir = sys.argv[1], sys.argv[2]
    os.makedirs(out_dir, exist_ok=True)
    n = 0
    w = h = 0
    bg = None
    for i, rgb in enumerate(iio.imiter(src, plugin="FFMPEG")):
        if bg is None:
            bg = detect_bg(rgb.astype(np.float32))
        h, w = rgb.shape[0], rgb.shape[1]
        nw, nh = int(round(w * SCALE)), int(round(h * SCALE))
        rgba = key_frame(rgb.astype(np.float32), bg)
        pil = Image.fromarray(rgba, "RGBA").resize((nw, nh), Image.LANCZOS)
        canvas = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        canvas.alpha_composite(pil, (int(round(SHIFT_X)), int(round(SHIFT_Y))))
        canvas.save(os.path.join(out_dir, f"{i:04d}.png"))
        n += 1
    print(f"frames={n} size={w}x{h} bg={bg} -> {out_dir}")


if __name__ == "__main__":
    main()
