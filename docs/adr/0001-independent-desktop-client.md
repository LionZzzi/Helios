# 独立实现 Helios 桌面客户端

Helios 首先面向 macOS，按 [DBX 的桌面界面](https://github.com/t8y2/dbx) 独立实现 MySQL 和 PostgreSQL 的日常操作。裁剪上游可以直接沿用更多交互细节，但需要长期处理其他数据库和部署方式带来的依赖。我们选择自行维护界面和连接逻辑，接受后续需要手动对照 DBX 调整细节的成本。

采用 Tauri 2 和 Rust 处理桌面集成与数据库访问，界面使用 Vue 3、TypeScript 和 CodeMirror 6。相较于用 Swift 重写整套桌面界面，这套组合方便复用编辑器能力，也为后续适配其他系统保留空间。
