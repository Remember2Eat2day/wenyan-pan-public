# -*- coding: utf-8 -*-
"""
文砚判 · 答题卡自动对齐引擎（OpenCV ECC）

一次进程处理一批：stdin 读一行 JSON，stdout 写一行 JSON。
与 RapidOCR-json 的 stdio 思路一致，但按「批处理」设计——
一次 spawn 处理整批卡，避免逐卡启动 Python 的开销，也不需要长驻状态机。

输入（一行 JSON）：
  {
    "template": "<base64 空白模板卡>",
    "images": ["<base64 学生卡>", ...],
    "options": {
      "minCorrelation": 0.85,
      "maxSide": 1600,
      "motion": "affine",
      "jpegQuality": 90,
      "maxIterations": 500
    }
  }

输出（一行 JSON）：
  {
    "ok": true, "engine": "opencv-align 1.0",
    "templateReady": true, "templateCorners": [[x,y], ...] | null,
    "items": [
      {
        "ok": true, "image": "<base64 jpeg>", "correlation": 0.93,
        "status": "ok" | "review" | "fallback", "corners": [[x,y],...],
        "reason": ""
      }
    ],
    "error": ""
  }

约定：
  - 卡面四角各印一个实心黑方块，建议 >= 8mm；左上角方块内含一个白色小圆点用于判向。
  - 若四角方块完全相同（无方向点），引擎会尝试 4 种旋转取 ECC 相关最高者，
    但建议始终印方向点以获得最稳结果。
  - 任何异常都降级为 status=fallback 并回传原图，绝不抛进程异常。
"""

import sys
import json
import base64
import math
import traceback

import cv2
import numpy as np

ENGINE_VERSION = "opencv-align 1.0"


# ------------------------------ 基础工具 ------------------------------

def decode_b64(s):
    """base64 字符串 -> BGR ndarray；失败返回 None。"""
    try:
        raw = base64.b64decode(s)
        buf = np.frombuffer(raw, dtype=np.uint8)
        img = cv2.imdecode(buf, cv2.IMREAD_COLOR)
        return img
    except Exception:
        return None


def encode_b64(img, quality):
    """BGR ndarray -> base64 JPEG 字符串。"""
    q = int(quality)
    q = 80 if q < 40 else (95 if q > 95 else q)
    ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), q])
    if not ok:
        return ""
    return base64.b64encode(buf.tobytes()).decode("ascii")


def limit_side(img, max_side):
    """长边超限则等比缩小，兼顾 ECC 速度与精度。返回 (新图, 缩放比例)。"""
    h, w = img.shape[:2]
    m = int(max_side)
    if m <= 0 or max(h, w) <= m:
        return img, 1.0
    scale = float(m) / float(max(h, w))
    nw = max(8, int(round(w * scale)))
    nh = max(8, int(round(h * scale)))
    return cv2.resize(img, (nw, nh), interpolation=cv2.INTER_AREA), scale


# ------------------------------ 四角方块检测 ------------------------------

def _area_ratio_bounds(img_area):
    """方块面积相对整图比例的合理区间。太小是噪点，太大可能是整块黑边。"""
    lo = max(40.0, img_area * 0.00006)
    hi = img_area * 0.035
    return lo, hi


def detect_markers(img):
    """
    检测四角黑色实心方块。
    返回 (corners, oriented)：
      corners 为按顺时针排列的 4 个中心点 [[x,y], ...]，起点为左上角；
      oriented=True 表示识别出方向点（左上角方块内的白点），顺序可信。
    """
    if img is None:
        return None, False
    h, w = img.shape[:2]
    area = float(h * w)
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)

    # Otsu 自适应阈值：扫描件整体偏灰也能稳定切出黑块
    _, bw = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    # 轻微闭运算补齐折痕造成的缺口，但不去角点
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3))
    bw = cv2.morphologyEx(bw, cv2.MORPH_CLOSE, kernel, iterations=1)

    contours, hierarchy = cv2.findContours(bw, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        return None, False
    if hierarchy is None:
        hierarchy = [None] * len(contours)
    else:
        hierarchy = hierarchy[0]

    lo, hi = _area_ratio_bounds(area)
    cands = []
    for i, cnt in enumerate(contours):
        a = cv2.contourArea(cnt)
        if a < lo or a > hi:
            continue
        x, y, bw_, bh = cv2.boundingRect(cnt)
        if bw_ < 6 or bh < 6:
            continue
        ar = bw_ / float(bh)
        if ar < 0.62 or ar > 1.62:
            continue
        solidity = a / float(bw_ * bh)
        if solidity < 0.72:
            continue
        # 近似四边形：拐角数 4~8（扫描毛边会多几个点）
        peri = cv2.arcLength(cnt, True)
        if peri <= 0:
            continue
        approx = cv2.approxPolyDP(cnt, 0.04 * peri, True)
        if len(approx) < 4 or len(approx) > 8:
            continue
        M = cv2.moments(cnt)
        if M["m00"] <= 0:
            continue
        cx = M["m10"] / M["m00"]
        cy = M["m01"] / M["m00"]
        # 有子轮廓 => 方块内部存在白点（方向标记）
        child = hierarchy[i][2] if i < len(hierarchy) and hierarchy[i] is not None else -1
        has_hole = False
        if child >= 0 and child < len(contours):
            hole_area = cv2.contourArea(contours[child])
            if hole_area >= a * 0.006:
                has_hole = True
        cands.append({
            "cx": cx, "cy": cy, "area": a, "hole": has_hole,
            "x": x, "y": y, "w": bw_, "h": bh
        })

    if len(cands) < 4:
        return None, False

    # 关键：角标必须落在四个角落。卡面中间的黑色填涂格不能被误当成角标。
    # 判据 = 离对应图像角点最近（而非面积最大）——印刷角标总在最角落，
    # 而涂卡格/文字块即使更黑更大，也离纸角更远。
    image_corners = [(0.0, 0.0), (float(w), 0.0), (float(w), float(h)), (0.0, float(h))]
    corners_zone = [None, None, None, None]  # TL, TR, BR, BL
    for c in cands:
        left = c["cx"] < w / 2.0
        top = c["cy"] < h / 2.0
        # image_corners 顺序固定为 [TL, TR, BR, BL]
        if top and left: idx = 0
        elif top and not left: idx = 1
        elif not top and not left: idx = 2
        else: idx = 3
        ic = image_corners[idx]
        dist = math.hypot(c["cx"] - ic[0], c["cy"] - ic[1])
        c["cornerDist"] = dist
        if corners_zone[idx] is None or dist < corners_zone[idx]["cornerDist"]:
            corners_zone[idx] = c
    picks = [c for c in corners_zone if c is not None]
    if len(picks) != 4:
        return None, False
    # 角标必须真的靠近纸角（距离 <= 图像短边 22%），否则视为未检测到
    max_corner_dist = min(w, h) * 0.22
    if any(c["cornerDist"] > max_corner_dist for c in picks):
        return None, False
    # 四角应彼此远离；若有两个落在同一小块区域，视为误检
    for i in range(4):
        for j in range(i + 1, 4):
            d = math.hypot(picks[i]["cx"] - picks[j]["cx"], picks[i]["cy"] - picks[j]["cy"])
            if d < min(w, h) * 0.25:
                return None, False

    # 按质心极角顺时针排序（图像坐标 y 向下，atan2 递增即顺时针）
    gx = sum(c["cx"] for c in picks) / 4.0
    gy = sum(c["cy"] for c in picks) / 4.0
    picks.sort(key=lambda c: math.atan2(c["cy"] - gy, c["cx"] - gx))

    hole_idx = next((i for i, c in enumerate(picks) if c["hole"]), -1)
    oriented = hole_idx >= 0
    if oriented:
        picks = picks[hole_idx:] + picks[:hole_idx]

    corners = [[round(c["cx"], 2), round(c["cy"], 2)] for c in picks]
    return corners, oriented


def rectify(img, corners, out_w, out_h):
    """把四角拉正到 (0,0)-(out_w,out_h) 的标准矩形。"""
    src = np.array(corners, dtype=np.float32)
    if src.shape != (4, 2):
        raise ValueError("四角坐标数量不对")
    dst = np.array([
        [0, 0], [out_w - 1, 0], [out_w - 1, out_h - 1], [0, out_h - 1]
    ], dtype=np.float32)
    M = cv2.getPerspectiveTransform(src, dst)
    return cv2.warpPerspective(img, M, (int(out_w), int(out_h)), flags=cv2.INTER_LINEAR)


def rotate_corners(corners, k):
    """顺时针顺序的角点整体轮转 k 位，用于无方向点时的 4 种朝向尝试。"""
    k = k % 4
    return corners[k:] + corners[:k]


# ------------------------------ ECC 精对齐 ------------------------------

def fit_to_canvas(img, out_w, out_h):
    """无方块分支：等比缩放后居中放到 out_w×out_h 灰底画布，避免非等比拉伸。"""
    h, w = img.shape[:2]
    scale = min(float(out_w) / float(w), float(out_h) / float(h))
    nw = max(8, int(round(w * scale)))
    nh = max(8, int(round(h * scale)))
    resized = cv2.resize(img, (nw, nh), interpolation=cv2.INTER_AREA)
    canvas = np.full((out_h, out_w, 3), 245, dtype=np.uint8)
    x = (out_w - nw) // 2
    y = (out_h - nh) // 2
    canvas[y:y + nh, x:x + nw] = resized
    return canvas, scale


def ecc_align(template_gray, warped_gray, warped_bgr, motion, max_iter):
    """
    用 ECC 求 warped -> template 的仿射/单应变换。
    返回 (对齐后 BGR, 相关系数 cc)。
    """
    if template_gray.shape != warped_gray.shape:
        warped_gray = cv2.resize(warped_gray, (template_gray.shape[1], template_gray.shape[0]),
                                 interpolation=cv2.INTER_AREA)
        warped_bgr = cv2.resize(warped_bgr, (template_gray.shape[1], template_gray.shape[0]),
                                interpolation=cv2.INTER_AREA)

    t = template_gray.astype(np.float32) / 255.0
    s = warped_gray.astype(np.float32) / 255.0

    if motion == "homography":
        warp = np.eye(3, dtype=np.float32)
        mt = cv2.MOTION_HOMOGRAPHY
    else:
        warp = np.eye(2, 3, dtype=np.float32)
        mt = cv2.MOTION_AFFINE

    criteria = (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT,
                int(max_iter) if int(max_iter) > 0 else 500, 1e-6)
    cc, warp = cv2.findTransformECC(t, s, warp, mt, criteria, None, 5)

    h, w = template_gray.shape[:2]
    if motion == "homography":
        aligned = cv2.warpPerspective(warped_bgr, warp, (w, h),
                                      flags=cv2.INTER_LINEAR + cv2.WARP_INVERSE_MAP)
    else:
        aligned = cv2.warpAffine(warped_bgr, warp, (w, h),
                                 flags=cv2.INTER_LINEAR + cv2.WARP_INVERSE_MAP)
    return aligned, float(cc)


def process_image(img_b64, tpl_info, opts):
    """
    单张学生卡对齐。返回 item dict；任何异常都回传原图并 status=fallback。
    """
    img = decode_b64(img_b64)
    if img is None:
        return {"ok": False, "image": img_b64 or "", "correlation": 0.0,
                "status": "fallback", "corners": None, "reason": "图片解码失败"}

    original = img.copy()
    max_side = opts["maxSide"]
    work, scale = limit_side(img, max_side)

    corners, oriented = detect_markers(work)
    if not corners:
        # 无方块分支（1.1.1）：跳过透视矫正，等比缩放居中后直接跑 affine ECC。
        # 与有方块分支同样用 minCorrelation 判定；低于阈值才降级原图。
        out_w, out_h = tpl_info["size"]
        fitted, _ = fit_to_canvas(work, out_w, out_h)
        fitted_gray = cv2.cvtColor(fitted, cv2.COLOR_BGR2GRAY)
        try:
            aligned, cc = ecc_align(tpl_info["gray"], fitted_gray, fitted,
                                    "affine", opts["maxIterations"])
        except Exception:
            # ECC 对完全不相关的图会抛"不收敛"，属预期的降级场景，不暴露底层异常文本。
            return {"ok": False, "image": img_b64 or "", "correlation": 0.0,
                    "status": "fallback", "corners": None,
                    "reason": "无方块 ECC 对齐失败（图内容与模板不相关）"}
        if cc < opts["minCorrelation"]:
            return {"ok": False, "image": img_b64 or "", "correlation": round(cc, 6),
                    "status": "fallback", "corners": None,
                    "reason": "无方块对齐相关系数低于阈值"}
        # 输出回到原图尺寸，避免前端归一化区域坐标漂移（与有方块分支一致）。
        oh, ow = original.shape[:2]
        if aligned.shape[0] != oh or aligned.shape[1] != ow:
            aligned = cv2.resize(aligned, (ow, oh), interpolation=cv2.INTER_CUBIC)
        return {
            "ok": True,
            "image": encode_b64(aligned, opts["jpegQuality"]),
            "correlation": round(cc, 6),
            "status": "ok",
            "corners": None,
            "reason": ""
        }

    out_w, out_h = tpl_info["size"]
    tpl_gray = tpl_info["gray"]

    best = None
    attempts = 1 if oriented else 4
    for k in range(attempts):
        try:
            c = rotate_corners(corners, k) if k else corners
            warped = rectify(work, c, out_w, out_h)
            warped_gray = cv2.cvtColor(warped, cv2.COLOR_BGR2GRAY)
            aligned, cc = ecc_align(tpl_gray, warped_gray, warped,
                                    opts["motion"], opts["maxIterations"])
            if best is None or cc > best[1]:
                best = (aligned, cc, c)
        except Exception:
            continue

    if best is None:
        return {"ok": False, "image": img_b64 or "", "correlation": 0.0,
                "status": "fallback", "corners": corners,
                "reason": "ECC 对齐计算失败"}

    aligned, cc, used_corners = best
    if not oriented and cc < opts["minCorrelation"]:
        return {"ok": False, "image": img_b64 or "", "correlation": round(cc, 6),
                "status": "fallback", "corners": used_corners,
                "reason": "疑似旋转角度无法确定，相关系数过低"}

    status = "ok" if cc >= opts["minCorrelation"] else "review"
    # 输出回到原尺寸，避免前端区域坐标漂移
    if scale != 1.0:
        oh, ow = original.shape[:2]
        aligned = cv2.resize(aligned, (ow, oh), interpolation=cv2.INTER_CUBIC)

    return {
        "ok": True,
        "image": encode_b64(aligned, opts["jpegQuality"]),
        "correlation": round(cc, 6),
        "status": status,
        "corners": [[round(p[0] / scale, 2), round(p[1] / scale, 2)] for p in used_corners],
        "reason": "" if status == "ok" else "对齐相关系数低于阈值，建议人工核对"
    }


def normalize_options(raw):
    o = raw if isinstance(raw, dict) else {}
    return {
        "minCorrelation": float(o.get("minCorrelation", 0.85)),
        "maxSide": int(o.get("maxSide", 1600)),
        "motion": "homography" if o.get("motion") == "homography" else "affine",
        "jpegQuality": int(o.get("jpegQuality", 90)),
        "maxIterations": int(o.get("maxIterations", 500))
    }


def run(payload):
    """处理整批请求，返回 output dict（保证可 JSON 序列化）。"""
    out = {
        "ok": False, "engine": ENGINE_VERSION,
        "templateReady": False, "templateCorners": None,
        "items": [], "error": ""
    }
    try:
        images = payload.get("images")
        if not isinstance(images, list):
            out["error"] = "images 必须是数组"
            return out
        opts = normalize_options(payload.get("options"))

        tpl = decode_b64(payload.get("template", ""))
        if tpl is None:
            out["error"] = "空白模板图片解码失败"
            return out
        tpl, _ = limit_side(tpl, opts["maxSide"])
        corners, oriented = detect_markers(tpl)

        if corners:
            # 原路径：以模板四角围成的矩形作为标准画布，透视拉正后做 ECC 基准。
            xs = [c[0] for c in corners]
            ys = [c[1] for c in corners]
            out_w = max(16, int(round(max(xs) - min(xs))))
            out_h = max(16, int(round(max(ys) - min(ys))))
            if max(out_w, out_h) > opts["maxSide"]:
                r = float(opts["maxSide"]) / float(max(out_w, out_h))
                out_w = max(16, int(out_w * r))
                out_h = max(16, int(out_h * r))
            tpl_warped = rectify(tpl, corners, out_w, out_h)
            tpl_gray = cv2.cvtColor(tpl_warped, cv2.COLOR_BGR2GRAY)
            tpl_info = {"gray": tpl_gray, "size": (out_w, out_h), "oriented": oriented, "no_marker": False}
        else:
            # 无方块分支（1.1.1）：模板不报错退出；画布用模板图本身尺寸
            # （tpl 已在上面 limit_side 收敛过，长边 <= maxSide），不透视矫正，
            # 直接取灰度做 ECC 基准。学生端据此走等比缩放 + affine ECC。
            out_h, out_w = tpl.shape[:2]
            out_w = max(16, int(out_w))
            out_h = max(16, int(out_h))
            tpl_gray = cv2.cvtColor(tpl, cv2.COLOR_BGR2GRAY)
            tpl_info = {"gray": tpl_gray, "size": (out_w, out_h), "oriented": False, "no_marker": True}

        out["ok"] = True
        out["templateReady"] = True
        out["templateCorners"] = corners
        for b64 in images:
            try:
                out["items"].append(process_image(b64, tpl_info, opts))
            except Exception as e:
                out["items"].append({
                    "ok": False, "image": b64 if isinstance(b64, str) else "",
                    "correlation": 0.0, "status": "fallback", "corners": None,
                    "reason": "对齐异常：" + str(e)
                })
    except Exception as e:
        out["error"] = str(e)
        out["debug"] = traceback.format_exc(limit=3)
    return out


def main():
    try:
        line = sys.stdin.readline()
        if not line.strip():
            print(json.dumps({"ok": False, "engine": ENGINE_VERSION, "error": "空请求"},
                             ensure_ascii=False))
            return 0
        payload = json.loads(line)
        result = run(payload)
    except Exception as e:
        result = {"ok": False, "engine": ENGINE_VERSION, "error": str(e), "items": []}
    sys.stdout.write(json.dumps(result, ensure_ascii=False) + "\n")
    sys.stdout.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main())
