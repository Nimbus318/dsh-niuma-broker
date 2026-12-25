<div align="center">

<a href="#安装">
  <img src="./docs/screenshots/hero-banner.png" alt="牛马经纪人 v0.2.0 · 让天下没有难找的工作" width="100%" />
</a>

<br />

[![DeepSeek Harness](https://img.shields.io/badge/DeepSeek%20Harness-Plugin-111111?style=flat-square)](https://github.com/deepseek-ai/deepseek-harness)
[![Platform](https://img.shields.io/badge/Platform-macOS%20%7C%20Linux%20%7C%20Windows-4B5563?style=flat-square)](#安装)
[![Companion](https://img.shields.io/badge/Companion-dsh--duangduang--chat-184E4A?style=flat-square)](#推荐搭配-dsh-duangduang-chat)
[![License: MIT](https://img.shields.io/badge/License-MIT-B88C3E?style=flat-square)](./LICENSE)

<p>
  <b>简体中文</b> · <a href="./README.en.md">English</a>
</p>

<p>
  <a href="#为什么做牛马经纪人">核心理念</a> ·
  <a href="#readme-job-search">目标寻岗</a> ·
  <a href="#readme-market-insights">市场洞察</a> ·
  <a href="#readme-work-achievements">工作成果</a> ·
  <a href="#readme-sidebar-workbench">右侧栏与悬浮对话</a> ·
  <a href="#readme-feature-details">详细功能</a> ·
  <a href="#安装">快速安装</a>
</p>

</div>

---

## 为什么做牛马经纪人

> 简历是最不重要的一环，你的目标，你对市场水温的感知，并围绕市场需求反向调整当下的工作投入与更长期的职业规划，这三点都远比简历重要得多。
>
> 换句话说，为了搞清楚这三点，你持续研究、做新的尝试，并根据反馈修正判断，你的简历很难不出众。
>
> 因此，虽然这个产品的入口是简历，但这只是作为一个出发点，最初始的信源，而最最核心的功能实际上都是围绕着前面说的三件事进行构建的：

<a name="readme-job-search"></a>

### 1. 首先，制定你的目标，找到真正对口的岗位

先设定你的目标方向、城市与关键词，明确工作区隐私授权边界并订阅目标公司官网招聘板定时巡检；巡检回来的在招岗位会结合真实履历筛选出真正对口的机会，给出深度解读、可带去面试的反问话术，并把面试与 Offer 截止时间同步至系统日程：

岗位列表支持 7 个通用类别的多选标签筛选，跨界岗位可同时命中多个类别；筛选仅影响当前视图，不改变求职目标或 AI 评估缓存。

<p align="center">
  <img src="./docs/animations/03-job-review-and-scheduling.webp" alt="目标设定、官网巡检、岗位深度解读、风险排雷与日程闭环同步" width="100%" />
  <br />
  <sub>围绕求职目标与官网巡检筛出对口岗位：AI 深度解读、可落地风险排雷（附面试反问话术）与系统日程自动联动</sub>
</p>

<a name="readme-market-insights"></a>

### 2. 然后，感知市场水温，看清真实招聘需求

<p align="center">
  <img src="./docs/animations/04-market-insights-and-actions.webp" alt="新版市场洞察：市场研判、市场走势、能力定位象限与公司格局热力图" width="100%" />
  <br />
  <sub>全新市场洞察（取代旧版五维雷达图）：市场研判与优先突破口、市场走势、能力定位象限与公司赛道热力图</sub>
</p>

<a name="readme-work-achievements"></a>

### 3. 最重要的，反向调整投入，从日常工作沉淀高价值成果

围绕**洞察页的市场观察与优先突破**，把真实招聘需求反向转化为当下工作重心与进阶学习方向；当你持续做出高价值成果，工具会仅从你明确授权的工作区对话静默提炼事实与原文引证，经你核对后标为对外可用，并自然融入多主干与岗位定向简历分支，随时用 18 套精致模板导出投递：

<p align="center">
  <img src="./docs/animations/01-work-achievement-capture.webp" alt="从授权工作区静默提炼成果，核对原文后写入简历" width="100%" />
  <br />
  <sub>从授权工作区静默提炼成果：核对对话原文 → 标为对外可用 → 自然融入简历</sub>
</p>

<p align="center">
  <img src="./docs/animations/02-resume-versions-and-review.webp" alt="多主干与岗位定向分支演进图谱及一键同步" width="100%" />
  <br />
  <sub>多主干母版 + 岗位定向分支演进图谱，主干沉淀新成果后一键同步落后分支</sub>
</p>

<p align="center">
  <img src="./docs/animations/05-templates-goals-and-patrol.webp" alt="18 套精致排版模板按需切换、细粒度隐私工作区授权与官网定时巡检" width="100%" />
  <br />
  <sub>18 套精致排版模板按需切换一键导出，同时细粒度划定隐私工作区边界与官网定时巡检规则</sub>
</p>

> **最后，一切都是水到渠成，我的大牛和千里马们，祝你找到一份真正想做的工作！**

---

<a name="readme-sidebar-workbench"></a>
<a name="推荐搭配-dsh-duangduang-chat"></a>

## v0.2.0 · 右侧栏工作台 × `dsh-duangduang-chat` 悬浮对话

> 在 **v0.2.0** 中，我们把牛马经纪人正式迁入 DeepSeek Harness **右侧栏工作台**（支持分栏同屏与一键全屏），并砍掉了容易抹平细分差异的旧版五维雷达图——左边和 AI 聊，右边实时看**岗位对照**、**简历预览**与**市场洞察**，不再切来切去。

<p align="center">
  <img src="./docs/animations/06-sidebar-workbench-and-duangduang.webp" alt="右侧栏工作台、@ 原生对话联动与全屏悬浮对话" width="100%" />
  <br />
  <sub>分栏同屏联动岗位对照与简历；一键全屏后，随时呼出 <code>dsh-duangduang-chat</code> 悬浮对话窗追问 AI</sub>
</p>

- **左侧主对话 `@` 原生联动与卡片一键带入**：在 DSH 输入框键入 `@` 检索插入岗位或简历引用；卡片、履历库与 JD 原句支持一键「`加入对话`」「`追问这句`」，随时在右侧统一工作台的**岗位对照**与**简历预览**中同步推进。
- **事实护栏逐行改稿**：支持 A4 预览与等宽 Markdown 快改切换；AI 改写严守已有履历事实、绝不编造数字，逐行对比并按条勾选应用、支持一键撤销。
- **强烈推荐搭配 · [`dsh-duangduang-chat`](https://github.com/Nimbus318/dsh-duangduang-chat)**：全屏看市场洞察或精修简历时，无需退出全屏即可随时呼出悬浮对话窗——各自独立安装、开箱联动，支持自由拖拽、三区磁吸回弹与气泡最小化：

<p align="center">
  <a href="https://github.com/Nimbus318/dsh-duangduang-chat">
    <img src="./docs/screenshots/08-duangduang-companion.png" alt="全屏市场洞察下呼出 dsh-duangduang-chat 悬浮对话窗" width="100%" />
  </a>
  <br />
  <sub>全屏市场洞察 + <code>dsh-duangduang-chat</code> 悬浮对话窗，专注看图也能随时追问</sub>
</p>

---

<a name="readme-feature-details"></a>

<details>
<summary><b>详细功能与实机截图</b>（点击展开）</summary>

<table>
  <tr><th scope="col">功能与使用场景</th><th scope="col">实机截图</th></tr>
  <tr>
    <td width="60%" valign="top">
      <strong>右侧栏工作台 · 官网定时巡检 · <code>@</code> 对话联动</strong>
      <br /><br />
      • <b>分栏岗位对照（1–5 岗）</b>：在右侧栏并排对比薪资口径、个人备注、优势与差距；支持左侧 <code>@</code> 引用与卡片一键「<code>加入对话</code>」<br />
      • <b>官网招聘板自动巡检</b>：订阅目标公司官网公开招聘页，按周期自动拉取新岗并核验下架状态，跨行业噪声自动拦截<br />
      • <b>城市目标筛选</b>：从活跃岗位和精选中排除不想去的城市；多城市岗位只要包含目标城市仍会保留，已收藏和跟进中的岗位可继续查看<br />
      • <b>全流程推进 + 系统日程</b>：新机会 → 已投递 → 面试中 → Offer 一屏掌控，面试与 Offer 截止时间自动同步至 macOS 日历与提醒事项
    </td>
    <td width="40%" valign="top">
      <a href="./docs/screenshots/01-jobs-matching.png">
        <img src="./docs/screenshots/01-jobs-matching.png" alt="右侧栏岗位对照、@ 内联引用、官网巡检与日程待办" width="320" />
      </a>
    </td>
  </tr>
  <tr>
    <td width="60%" valign="top">
      <strong>岗位深度解读 · 风险排雷与面试反问话术</strong>
      <br /><br />
      • <b>逐条对标真实履历</b>：点开岗位即刻拆解值得优先推进的切入点与该提前讲清的指标口径<br />
      • <b>可落地的风险排雷</b>：标出隐性门槛与规模落差，每条风险附带<b>可直接带去面试的反问话术</b><br />
      • <b>一键定位 JD 原文 + 追问这句</b>：每条判断均可回跳原 JD 高亮句，或直接送入对话框继续追问
    </td>
    <td width="40%" valign="top">
      <a href="./docs/screenshots/02-job-detail.png">
        <img src="./docs/screenshots/02-job-detail.png" alt="岗位深度解读、风险排雷与 JD 原文高亮" width="320" />
      </a>
    </td>
  </tr>
  <tr>
    <td width="60%" valign="top">
      <p><strong>市场洞察：把真实在招 JD 变成可落地的行动面板</strong></p>
      <p>v0.2.0 砍掉容易抹平细分领域差异的五维雷达图，直接基于订阅的真实在招 JD 与定稿简历衡量市场水温。</p>
      <hr />
      <p>
      <b>① 市场研判 · 单步行动建议</b><br />
      凝练当下市场风向与优先突破口，每条建议直连写进简历、筛出对应 JD 或发起深入研究会话。
      </p>
      <p>
      <b>② 市场走势（存量与近 7 日上新）</b><br />
      跟踪在招存量、每日新开与已核验下架节奏，看清真实扩招窗口。
      </p>
      <p>
      <b>③ 能力定位象限（JD 普及度 × 高阶占比）</b><br />
      自动归并同级任选语言（如 Go / Python / C++），直观区分「简历已实证」「成果待入简历」与「待补证明」，点击气泡直查 JD 原句。
      </p>
      <p>
      <b>④ 公司格局热力图 &amp; 城市机会测算</b><br />
      按热力降序呈现各家公司在核心赛道的放岗密度，并测算拓展目标外城市带来的净新增岗位。
      </p>
    </td>
    <td width="40%" valign="top">
      <a href="./docs/screenshots/03-market-insights-full.png">
        <img src="./docs/screenshots/03-market-insights-full.png" alt="市场洞察全景：市场研判、市场走势、能力定位象限、公司格局热力图与城市机会" width="320" />
      </a>
      <p align="center"><sub>点击查看完整高清全景</sub></p>
    </td>
  </tr>
  <tr>
    <td width="60%" valign="top">
      <strong>工作对话静默挖掘 · 先审后用的个人履历库</strong>
      <br /><br />
      • <b>从日常工作自动沉淀</b>：仅读取你明确勾选授权的工作区对话，静默提炼值得写进简历的工程成果与复盘<br />
      • <b>严守事实护栏，先审后用</b>：新成果先进入「待核对」，绝不编造数字，核对口径后再标为「对外可用」<br />
      • <b>逐字原文引证 + 一键写回</b>：每条成果保留对话原文，支持一键自然融入主干或定向简历
    </td>
    <td width="40%" valign="top">
      <a href="./docs/screenshots/04-work-evidence.png">
        <img src="./docs/screenshots/04-work-evidence.png" alt="工作对话感知与先审后用的履历库" width="320" />
      </a>
    </td>
  </tr>
  <tr>
    <td width="60%" valign="top">
      <strong>多主干 + 岗位定向分支 · 简历版本演进图谱</strong>
      <br /><br />
      • <b>清晰三轨演进视图</b>：维护长期演进的通用主干（<code>v1 → v2 → v3</code>），同时按不同赛道或具体岗位派生独立定向版<br />
      • <b>主干更新一键同步</b>：主干并入新成果后，图谱自动标注落后分支（<code>↑ 主干 v3</code>），一键同步最新指标且保留岗位定制结构<br />
      • <b>全版本回溯与归档</b>：右侧实时预览每一版 A4 排版，支持精简旧版与随时归档恢复
    </td>
    <td width="40%" valign="top">
      <a href="./docs/screenshots/05-resume-branch-graph.png">
        <img src="./docs/screenshots/05-resume-branch-graph.png" alt="清晰三轨多主干与岗位定向分支演进图谱" width="320" />
      </a>
    </td>
  </tr>
  <tr>
    <td width="60%" valign="top">
      <strong>版本库快切 · 事实护栏逐行改稿 · 18 套模板与 A4 导出</strong>
      <br /><br />
      • <b>清晰的版本库下拉</b>：集中切换主干母版与岗位定向版，落后分支直接提示同步主干<br />
      • <b>逐行对比改稿 + 一键撤销</b>：AI 改稿按行呈现改动明细，支持逐条勾选应用、冲突保护与一键撤销<br />
      • <b>18 套精致排版与高清 PDF</b>：打开模板栏即可按需切换 18 套样式，所见即所得实时预览并导出 PDF
    </td>
    <td width="40%" valign="top">
      <a href="./docs/screenshots/06-resume-workspace.png">
        <img src="./docs/screenshots/06-resume-workspace.png" alt="简历版本库下拉切换、新成果提醒与实时 A4 预览" width="320" />
      </a>
    </td>
  </tr>
  <tr>
    <td width="60%" valign="top">
      <strong>细粒度隐私授权 · 系统日历联动与模型独立路由</strong>
      <br /><br />
      • <b>按工作区精准划界</b>：仅勾选「<code>工作</code>」目录，绝不触碰「<code>生活</code>」与「<code>创作</code>」，后台任务默认关闭、独立开关<br />
      • <b>原生打通系统日程</b>：直连 macOS 日历、提醒事项（及 Things），自动同步面试安排与 Offer 答复截止<br />
      • <b>模型与推理强度分流</b>：深度分析与轻量 Tab 补全可分别指定模型及思考强度，兼顾质量与响应速度
    </td>
    <td width="40%" valign="top">
      <a href="./docs/screenshots/07-settings-automation.png">
        <img src="./docs/screenshots/07-settings-automation.png" alt="来源与同步设置：按工作区精准授权、系统日历联动与模型独立路由" width="320" />
      </a>
    </td>
  </tr>
</table>

</details>

---

## 安装

> **告诉你的 Agent 这个项目链接，ta 知道怎么装的。**

<details>
<summary><b>手动安装</b>（点击展开）</summary>

<br />

需要 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) `>=0.2.2-rc.5 <0.5.0-0` 与 Node.js `>=22`（使用 AI 能力前需在 DSH 中配置至少一个模型）。

- **界面安装（推荐）**：打开 DeepSeek Harness → 左侧栏 **插件** → **添加插件** → 填入 `dsh-niuma-broker`（或 [Releases](https://github.com/Nimbus318/dsh-niuma-broker/releases/latest) 下载的 `dsh-niuma-broker-0.2.1.tgz` 本地路径）→ **安装并启用**。
- **CLI 安装**（桌面端需先完全退出；Web 端将 `desktop` 改为 `web`）：

```bash
dsh plugin --profile desktop add dsh-niuma-broker
# 推荐搭配全屏悬浮对话窗（可选）
dsh plugin --profile desktop add dsh-duangduang-chat
```

> 最佳体验平台为 **macOS**（原生支持系统日历、提醒事项与 Things 同步），Linux / Windows 支持核心简历、岗位与洞察功能。

</details>

---

## 说明与许可

- **数据与模型调用**：插件没有独立的云端后台，简历、履历库与岗位记录默认保存在本机 `~/.dsh/profiles/<profile>/career-broker/`；使用 AI 匹配、深度解读或工作提炼时，相关上下文会发往你在 DSH 中自行配置的模型服务商。
- **可控与克制**：后台工作提炼、官网定时巡检与展开自动解读默认关闭，由你按需开启；工作提炼支持按目录勾选工作区，请勿勾选包含受 NDA 约束保密信息的目录。不模拟登录，也不代投递。
- **免责与开源协议**：内置公司列表仅作公开招聘页快捷入口，与所列公司无任何关联；AI 建议仅供参考，投递前请由本人核实。本项目采用 [MIT License](./LICENSE)，第三方开源声明见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。
- 社区友链 · [LINUX DO](https://linux.do/)
