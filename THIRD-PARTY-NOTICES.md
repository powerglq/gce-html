# 第三方组件声明 / Third-Party Notices

本项目仅使用浏览器原生能力运行，不依赖任何构建工具或包管理器；以下第三方库以预编译文件的形式内嵌在 `vendor/` 目录中随项目一起分发。按其各自许可证要求，在此列出版权与许可信息。

---

## Vue 3

- 文件：`vendor/vue.global.prod.js`
- 版本：v3.5.46
- 版权：(c) 2018-present Yuxi (Evan) You and Vue contributors
- 许可证：MIT License
- 项目主页：https://github.com/vuejs/core

## SortableJS

- 文件：`vendor/Sortable.min.js`
- 版本：v1.15.2
- 许可证：MIT License
- 项目主页：https://github.com/SortableJS/Sortable

## sql.js

- 文件：`vendor/sql-wasm.js`、`vendor/sql-wasm-data.js`（WebAssembly 二进制的 base64 编码，用于绕开 `file://` 协议下的 fetch 限制，内容与 sql.js 官方发行的 `sql-wasm.wasm` 一致）
- 许可证：MIT License
- 项目主页：https://github.com/sql-js/sql.js
- 说明：sql.js 本身是将 SQLite（Public Domain）通过 Emscripten 编译为 WebAssembly 的产物，SQLite 部分不受版权限制。

---

以上库均按各自原始许可证条款使用，版权归属各自作者与贡献者。本项目的其余代码遵循根目录 `LICENSE` 文件所列的 MIT 协议。
