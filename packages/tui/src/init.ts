import type { SkillRegistration } from '@deepseek-ai/dsh-skill'

/** DSH 将用户的 /init 和本指令分别记入会话，文件操作由当前 Agent 的工具执行。 */
export const initSkill: SkillRegistration = {
  name: 'init', source: 'runtime', invocation: { userInvocable: true, modelInvocable: false },
  description: '检查当前项目，创建或完善 AGENTS.md 项目指南',
  content: [
    '为后续在当前工作目录工作的编程助手初始化项目指南。先检查当前目录中的 AGENTS.md、CLAUDE.md 和 README，了解现有规则。',
    '根据仓库实际使用的构建清单、任务脚本、CI、主要入口及有代表性的源文件，核实项目用途、模块职责和关键调用关系。按项目规模选择必要的文件。',
    '指南应简洁说明如何构建、运行、检查和执行单个测试，引用实际存在的命令。优先说明需要跨文件阅读才能理解的架构和项目特有约束。省去通用建议、目录清单和无依据的惯例。',
    '当前目录缺少项目指南时，在该目录创建 AGENTS.md。已有指南时先读完，保留原有规则和用户改动，沿用已有文件，给出具体改进建议。用户明确要求更新时再局部编辑。',
    '只处理当前工作目录的项目指南。保留已有符号链接、目录外的文件、全局配置和其他项目文件。指南中省去密钥和私人信息。遵守当前权限和审批结果。',
    '完成后核对文件内容，说明实际创建、修改或建议的内容。受权限限制时明确说明并给出可用的指南草稿。',
  ].join('\n'),
}
