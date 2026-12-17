# 字体来源与许可

原型内嵌的字体均为 SIL Open Font License 1.1 授权的开源字体，仅用于离线原型渲染。

| 字体 | 来源 | 许可 |
|---|---|---|
| Noto Sans SC（变量字体子集） | 本机已安装的 `NotoSansSC-VF.ttf`，由构建脚本按原型实际用字裁切为 WOFF2 子集；上游：https://fonts.google.com/noto/specimen/Noto+Sans+SC | SIL Open Font License 1.1 — https://openfontlicense.org/ |
| Manrope（变量 400–800，Latin 子集） | Google Fonts：https://fonts.google.com/specimen/Manrope | SIL Open Font License 1.1 — https://openfontlicense.org/ |
| JetBrains Mono（500 / 600，Latin 子集） | Google Fonts：https://fonts.google.com/specimen/JetBrains+Mono | SIL Open Font License 1.1 — https://openfontlicense.org/ |

说明：

- `noto-sans-sc-subset.woff2` 仅覆盖当前原型使用到的字形。若后续在 HTML/JS 中加入新汉字，请重新运行 `build.py`，脚本会重新生成子集；未覆盖的字形会回落到系统苹方/微软雅黑/Noto Sans SC。
- Manrope 与 JetBrains Mono 的 WOFF2 文件从 Google Fonts CSS 的 Latin 子集地址取得。
- 字体文件本身受各自 OFL 许可约束，不改变本项目其他代码与设计文档的使用方式。
