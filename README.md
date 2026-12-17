# DSH 插件集合

本仓库用于集中存放与发布 **the coding harness（DSH）插件**。每个插件是 `plugins/` 下的一个独立 bundle 目录，包含 `package.json`、`cordis.patch.yml` 以及运行时文件；安装到 DSH profile 后对所有会话生效并在重启后保留。

本仓库**只发布 `plugins/` 目录**下的插件源码。工作区里的脚手架、参考文档、本地记忆、内部资料等均不纳入版本控制。

## 目录结构

```
deepseek-harness-plugins/
├── README.md                 # 本说明
├── .gitignore                # 白名单：仅放行 plugins/ 与根目录说明文件
└── plugins/                  # 插件集合（唯一发布内容）
    ├── .gitkeep
    └── <plugin-name>/         # 每个插件一个 bundle 目录
        ├── package.json       # 包名、版本、入口、files 清单、engines.dsh
        ├── cordis.patch.yml   # profile 加载时 insert 的插件行
        ├── src/               # Host / Client 源码
        ├── client.js          # 客户端入口（若含 UI）
        ├── locale/            # 多语言元数据
        ├── icon.svg           # 图标
        └── docs/DETAIL.md     # 插件详情页
```

## 当前插件

| 插件 | 目录 | 说明 |
|---|---|---|
| dsh-xingtu-ticket | `plugins/dsh-xingtu-ticket/` | 把星图事项同步成本地工单中心，支持跨工作区派单、执行回执、看门狗与受控回写 |

（新增插件后在此表补一行即可。）

## 新增一个插件

1. 在 `plugins/` 下新建目录，按 DSH bundle 规范放入 `package.json`、`cordis.patch.yml`、`src/`、入口文件、`locale/`、`icon.svg` 等。
2. `package.json` 的 `name` 与 `cordis.patch.yml` 里 `insert[].name` 保持一致（用包名引用，不用路径）。
3. 用 DSH 的静态校验脚本检查 manifest / patch / locale / icon / 入口一致性，并跑构建与语法检查。
4. 校验通过后直接提交：`git add plugins/<name> && git commit && git push`；`.gitignore` 已按白名单放行 `plugins/` 下的新目录。

## 隐私约定

- 账号、密码、内网地址、真实工单号等敏感信息**不得**进入本仓库。测试脚本使用占位符或环境变量，含真实数据的原件只在本地内部目录保存。
- `.gitignore` 与 `.git/info/exclude` 已排除 `docs/`、`.workbuddy/`、`.refs/`、`.tools/` 等非发布目录；提交前请用 `git status` 确认暂存内容只有 `plugins/` 与根目录说明文件。
