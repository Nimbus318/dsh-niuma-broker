# Niuma Broker · Make finding the right job effortless

> Your resume is the least important link in the chain. Knowing your target, sensing the real temperature of the market, and feeding market demand back into what you invest in today and where your career heads next—all three matter far more than the resume itself.
>
> Put differently: when you keep researching, trying new things, and adjusting your judgment from real feedback to nail those three, it is hard for your resume *not* to stand out.
>
> So even though the entry point of this product is your resume, it is only a starting point—an initial signal. Every core capability is built around those three things:

## Core Capabilities

### 1. Define your target and find roles that actually fit
- **Goal-setting & privacy scope**: Choose job categories (a single-level multi-select; matching any category is sufficient) and set your target role direction, cities, and keywords while scoping work capture strictly to authorized folders.
- **Career board patrols**: Subscribe to target employers' public boards to pull fresh openings and verify closed roles automatically, paired with match rationales and gap notes.
- **AI Deep Read & Red Flags**: Break down strengths and scope leaps against your real track record, paired with ready-to-ask interview questions and direct jumps back to highlighted JD sentences.
- **Application tracking & schedule sync**: Bring New → Applied → Interview → Offer into one view, with sync to Apple Calendar, Reminders, or Things on macOS and `.ics` export.

### 2. Sense the market temperature and real hiring demand (Market Insights)
- **Market Brief & Hiring Velocity**: Combine live openings, 7-day additions, verified closures, and finalized resumes into a concise market brief and single next action.
- **2D Skill Positioning Quadrant**: Map JD share, senior weight, and personal proof coverage (merging interchangeable language choices cleanly), with one-click jumps to JD quotes, resume weaving, or study chats.
- **Company × Track Heatmap & City Expansion**: Rank employer hiring concentration from hottest top-left down and preview net-new roles before expanding target cities.

### 3. Adjust investments upstream and capture high-value wins
- **Steer effort from Market Insights**: Use **Market Insights' market observation and priority breakthroughs** to turn live hiring demand and skill-quadrant gaps into clear priorities for daily work and deep study.
- **Work achievement capture**: Reads only the DSH workspace folders you explicitly authorize to distill achievements with verbatim source excerpts. Review metrics in `Pending` before marking them `Shareable`.
- **Multi-master & role-tailored branches**: Clean 3-lane version graph separating master resumes from tailored branches, with one-click master sync, live chat editing, Tab autocomplete, 18 on-demand templates, and A4 PDF export.

### 4. Right Sidebar Workbench & Floating Chat Companion (v0.2.0)
- **Docked inside DSH Right Sidebar**: Supports both split view and 1-click fullscreen—chat on the left while switching seamlessly across **Job Matrix**, **Resume Preview**, and **Market Insights** in the unified Right Sidebar workbench; reference roles/resumes with `@` or send any card or JD quote directly with `Add to chat` / `Ask in chat`.
- **Fact-guarded line-by-line edits**: Switch between live A4 preview and monospace Markdown; AI edits never fabricate numbers and apply selectively line by line with 1-click undo.
- **Recommended Companion · [`dsh-duangduang-chat`](https://github.com/Nimbus318/dsh-duangduang-chat)**: An independently installed floating conversation overlay so you can ask follow-up questions in fullscreen without breaking focus.

> **In the end, everything falls into place naturally. To every builder and rising talent out there—wishing you a role you genuinely want to do!**

## Notes

- The plugin stores its **state** on your machine under `~/.dsh/profiles/<profile>/career-broker/`. AI features send relevant context to the model provider you configure in DSH. Deep tasks and Tab autocomplete can use separate models and reasoning settings.
- **Opt-In & Scoped**: Background work distillation, career board patrols, and auto-analysis on open all start **OFF** until enabled. Authorize only personal or sanitized workspace folders—never send NDA-restricted confidential material. Never simulates logins or auto-applies.
