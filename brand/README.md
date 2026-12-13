# 文砚判 · Logo 最终交付

面向教师的 AI 自动阅卷程序。  
定稿方向：**02 砚印 · 右上切池**。  
核心基因：砚形、文骨、朱批；主形随主题色，朱砂固定。

---

## 1. 先看什么

| 用途 | 文件 |
|---|---|
| 浅色横版主组合 | `svg/wenyanpan-lockup-light.svg` |
| 深色横版主组合 | `svg/wenyanpan-lockup-dark.svg` |
| 图形标（透明） | `svg/wenyanpan-symbol.svg` |
| 16px 简化图形标 | `svg/wenyanpan-symbol-simple.svg` |
| App 图标 1024 | `app-icons/wenyanpan-app-icon-light-1024.png` |
| 深色 App 图标 1024 | `app-icons/wenyanpan-app-icon-dark-1024.png` |
| favicon | `app-icons/wenyanpan-favicon.ico` |
| 图标组合预览 | `png/wenyanpan-icon-set.png` |
| 规范总览 | `spec/wenyanpan-brand-01.png`、`02.png`、`03.png` |

建议先打开三张规范图，再使用 SVG 源文件。

---

## 2. 颜色

| Token | 色值 | 用途 |
|---|---|---|
| Ink | `#1D2926` | 字标、正文 |
| Paper | `#F3F1E9` | 浅色底 |
| Theme / 松烟青 | `#4E6B61` | 默认主题主形 |
| Cinnabar / 朱砂 | `#B4462F` | 固定点缀，不参与换色 |
| Deep Ink | `#1E2623` | 深色底 |
| Dark Tint | `#C9D8D1` | 深底主形提亮 |
| Dark Cinnabar | `#C75D43` | 深底朱砂提亮（只提明度） |

可替换主题：黛蓝 `#43586A`、檀褐 `#6A5546`、玄墨 `#262E2B`。

CSS 接入示例：

```css
:root {
  --logo-mark: #4E6B61;
  --logo-accent: #B4462F;
  --logo-wordmark: #1D2926;
}

[data-theme="dark"] {
  --logo-mark: #C9D8D1;
  --logo-accent: #C75D43;
  --logo-wordmark: #F1EFE7;
}
```

朱砂只用于点/小面积；不要拿它做大面积底色。

---

## 3. 尺寸与边距

- 图形标最小 **24px**；24–31px 用完整版，**≤23px 用简化版**。
- 横版组合最小宽度 **110px**；低于此值只用图形标。
- 安全边距 = **0.5 × 图形高度**。
- App 图标提供 **1024 / 512 / 256 / 128 / 64**；favicon 提供 **16 / 32 / 48 / .ico**。
- 16px 使用简化版：去砚池、加粗笔画、放大朱点。

---

## 4. 使用规则

**可以：**
- 等比缩放。
- 主形跟随界面主题色。
- 浅底用浅色组合，深底用深色组合。
- 单色印刷用 mono 文件；朱点会变成留白圆点。

**不要：**
- 拉伸、压扁、旋转。
- 加描边、投影、发光、渐变、3D。
- 移动朱点的位置，或把朱点改成红勾/红叉/红笔。
- 把图形塞进圆形、方形等其他容器里。
- 在低对比底色上使用。

---

## 5. 目录

```
final/
  svg/          矢量母版（横版、图形标、字标、深/浅/单色、App 图标、favicon）
  png/          常用透明/带底 PNG
  app-icons/    1024–16px App 图标、favicon.ico
  spec/         三张规范图（PNG + SVG）
  tokens.json   颜色、尺寸、文件索引
  README.md     本文件
```

字标已转曲，**不依赖字体文件**。  
字标骨架来自 Noto Serif SC；后续如需更定制的笔画（例如调整“判”的竖钩），可在此版本上继续重绘。
