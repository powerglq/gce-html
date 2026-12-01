# GCE-Html

仿照 [GCE 浏览器扩展](https://github.com/powerglq/gce)（GCE启动器）独立实现的单页网页版新标签页/启动页。

与原版 GCE 浏览器扩展**完全独立、无任何代码或数据关联**——不依赖 Chrome 扩展 API，不需要安装扩展，用浏览器直接打开一个 HTML 文件即可使用；在尽量贴近原版界面与交互的前提下，用「单 HTML 入口 + 本地 SQLite 数据库」的零构建方案重新实现。

## 特性

- **多引擎搜索**：百度 / Google / DuckDuckGo / Yandex，支持书签联想建议
- **书签分组管理**：分组侧栏、拖拽排序、拖拽跨分组移动、分类图标选择
- **Dock 固定区**：把常用书签固定到底部 Dock，支持从外部网页直接拖链接过来
- **记事本**：多笔记管理、拖拽排序、字号/字体切换、图片粘贴与拖拽上传、图片预览
- **收纳箱**：按域名自动分类展示（视频/代码/商品/公众号/文章/文档/链接），数据来源依赖导入备份（见下方「已知差异」）
- **小组件**：时钟（支持 24 小时制）、日期星期、中国农历（浏览器内置计算，不联网）、天气（Open-Meteo API）
- **主题**：深色 / 浅色 / 跟随系统，一键循环切换
- **背景设置**：本地图片上传或远程图片地址，支持遮罩强度、模糊、位置、填充方式调节
- **数据备份**：导出/导入 JSON 备份，覆盖设置、搜索引擎、分组、书签、记事本与收纳箱；支持清空指定类别的数据
- **外观自定义**：图标大小、圆角、卡片透明度、卡片内边距、分组名称显示方式等

## 快速开始

本项目**零依赖、零构建**，不需要 Node.js、npm 或任何构建工具。

```bash
git clone https://github.com/powerglq/gce-html.git
# 或
git clone https://gitee.com/coolteam/gce-html.git
```

克隆后直接双击 `index.html` 即可在浏览器中打开使用。

> 项目所有脚本均以普通 `<script>` 标签加载（非 ES Module），sql.js 所需的 WebAssembly 二进制也已预先转换为 base64 内嵌在 `vendor/sql-wasm-data.js` 中，因此**在 `file://` 协议下双击打开即可正常运行**，不受 Chrome 对本地文件的 CORS / fetch 限制影响。

## 数据与隐私

- 所有数据（设置、搜索引擎、分组、书签、记事本、收纳箱、背景图）均通过 [sql.js](https://github.com/sql-js/sql.js) 在浏览器内存中维护一份真实的 SQLite 数据库，每次写操作后导出为二进制存入浏览器的 IndexedDB。
- 数据**仅保存在本机浏览器中，不上传、不追踪**。
- 多个标签页打开本页面时，通过 `BroadcastChannel` 实时同步数据变更。
- 书签与搜索引擎图标通过公开的 favicon 展示服务获取（不读取或缓存图标原始字节），仅用于图标展示。

## 项目结构

```
index.html              # 入口页面，按顺序加载所有脚本
vendor/                 # 第三方库（预编译，见 THIRD-PARTY-NOTICES.md）
  vue.global.prod.js      # Vue 3 全局运行时
  Sortable.min.js         # 拖拽排序
  sql-wasm.js             # sql.js 运行时
  sql-wasm-data.js        # sql.js 的 WebAssembly 二进制（base64 内嵌）
src/
  app.js                  # Vue 组件与根应用
  store.js                # 业务层：对 SQLite 的读写封装
  db.js                   # SQLite (sql.js) + IndexedDB 持久化层
  model.js                # 数据清洗、默认值与合法性校验
  groupIcons.js           # 分类图标 SVG 库
  siteCache.js            # 书签/引擎站点信息缓存
  weather.js              # Open-Meteo 天气 API 封装
  lunar.js                # 中国农历格式化（浏览器内置，不联网）
  image.js                # 图片压缩处理（背景图 / 图标）
  imageAttachmentRepo.js  # 记事本图片二进制的独立 IndexedDB 存储
  feedback.js             # 全局提示（toast）与确认弹窗
  uid.js                  # 唯一 ID 生成
  theme.css               # 全站样式
```

## 与原版 GCE 扩展的已知差异

本项目尽力在界面与交互上向原版对齐，但受限于「普通网页 vs 浏览器扩展」的能力边界，以下几点是刻意的取舍，而非遗漏：

- **收纳箱数据来源**：原版扩展的收纳箱数据来自配套手机 App 的分享导入，该 App 不在本项目范围内；本项目的收纳箱面板功能完整，但数据只能通过「导入备份」获得。
- **图标/标题抓取方式**：原版扩展可用 host_permissions 直接请求目标网站获取高质量图标与真实页面标题；普通网页无法越权读取其它网站的响应内容，因此本项目改用公开的 favicon 展示服务，仅做图标展示，不抓取网页标题。
- **站点缓存**：原版的「清空站点缓存」对应浏览器扩展的 `chrome.storage.local`，本项目用网页的 `localStorage` 做等价实现。
- **更新检查**：原版扩展会检查 GitHub/Gitee 上的新版本；网页没有「安装版本」的概念，本项目不提供此功能。
- **图片预览的双指缩放/平移**：评估后认为使用场景较窄（仅记事本内放大查看单张图片），暂未实现。

## 技术栈

- [Vue 3](https://vuejs.org/)（全局版本，运行时模板编译，无需构建步骤）
- [sql.js](https://github.com/sql-js/sql.js)（浏览器内 SQLite）+ IndexedDB 持久化
- [SortableJS](https://github.com/SortableJS/Sortable)（拖拽排序）
- 原生 JavaScript（无 TypeScript、无打包工具）

第三方库的版权与许可信息见 [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md)。

## 开源协议

[MIT License](./LICENSE)，与所仿照的 GCE 项目一致。
