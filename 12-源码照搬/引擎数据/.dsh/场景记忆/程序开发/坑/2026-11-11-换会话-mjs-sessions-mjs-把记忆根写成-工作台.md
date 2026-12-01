---
title: `switch-session.mjs` / `sessions.mjs` 把记忆根写成 `<工作台>\引擎\场景记忆`（公开模板里不存在，真
description: 2026-11-11（工具坑·跨项目）：`switch-session.mjs` / `sessions.mjs` 把记忆根写成 `<工作台>\引擎\场景记忆`（公开模板里不存在，真正的家是 `引擎数据\.dsh\场景记忆`），面板→记忆映射还是完整交付版的 8
date: 2026-11-11
tags: [坑, 工具坑·跨项目]
source: 场景私有记忆.md §五（2026-11-13 拆分）
consolidated_into: 定论/换会话.md
---

# `switch-session.mjs` / `sessions.mjs` 把记忆根写成 `<工作台>\引擎\场景记忆`（公开模板里不存在，真

2026-11-11（工具坑·跨项目）：`switch-session.mjs` / `sessions.mjs` 把记忆根写成 `<工作台>\引擎\场景记忆`（公开模板里不存在，真正的家是 `引擎数据\.dsh\场景记忆`），面板→记忆映射还是完整交付版的 8 个面板 ⇒ 对模板 5 个面板恒报「无交接文件」，轮换被硬闸拦死。已修（改按 `DSH_HOME` 解析 + 换成模板 5 个面板）。另：老会话 id 没有 `session-` 前缀（如 `199809da-…`），`archive-session.mjs` 必须两个形态都试；`workspace/archiveSession` 失败也回 **HTTP 200 + `ok:false`**，只看状态码会把失败当成功。
