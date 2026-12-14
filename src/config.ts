import { Schema } from "koishi"

export interface MilkyActionsConfig {
  readonly nudge: boolean
  readonly react: boolean
  readonly recall: boolean
  readonly like: boolean
  readonly mute: boolean
  readonly wholeMute: boolean
  readonly essence: boolean
  readonly setCard: boolean
  readonly setTitle: boolean
  readonly kick: boolean
}

export interface MilkyEventsConfig {
  readonly nudge: boolean
  readonly wakeOnNudge: boolean
  readonly nudgeWakeCooldownSeconds: number
  readonly recall: boolean
  readonly reaction: boolean
  readonly mute: boolean
  readonly wholeMute: boolean
  readonly essence: boolean
  readonly memberChange: boolean
  readonly wakeOnMemberJoin: boolean
}

export interface MilkyToolsConfig {
  readonly memberInfo: boolean
  readonly groupInfo: boolean
  readonly forwardRead: boolean
}

export interface MilkySafetyConfig {
  readonly maxMuteSeconds: number
  readonly maxLikeCount: number
  readonly recallAllowOthers: boolean
  readonly protectedUsers: string[]
}

export interface Config {
  readonly actions: MilkyActionsConfig
  readonly events: MilkyEventsConfig
  readonly tools: MilkyToolsConfig
  readonly safety: MilkySafetyConfig
}

export const defaultConfig = (): Config => ({
  actions: {
    nudge: true,
    react: true,
    recall: true,
    like: true,
    mute: false,
    wholeMute: false,
    essence: false,
    setCard: false,
    setTitle: false,
    kick: false,
  },
  events: {
    nudge: true,
    wakeOnNudge: true,
    nudgeWakeCooldownSeconds: 0,
    recall: true,
    reaction: true,
    mute: true,
    wholeMute: true,
    essence: true,
    memberChange: true,
    wakeOnMemberJoin: false,
  },
  tools: {
    memberInfo: true,
    groupInfo: true,
    forwardRead: true,
  },
  safety: {
    maxMuteSeconds: 600,
    maxLikeCount: 10,
    recallAllowOthers: false,
    protectedUsers: [],
  },
})

export const Config: Schema<Config> = Schema.object({
  actions: Schema.object({
    nudge: Schema.boolean().default(true).description("启用戳一戳动作（`<nudge />`）"),
    react: Schema.boolean().default(true).description("启用群消息表情回应动作（`<react />`）"),
    recall: Schema.boolean().default(true).description("启用撤回消息动作（`<recall />`）"),
    like: Schema.boolean().default(true).description("启用名片点赞动作（`<like />`）"),
    mute: Schema.boolean().default(false).description("启用群成员禁言/解禁动作（`<mute />`，需群管权限）"),
    wholeMute: Schema.boolean().default(false).description("启用全员禁言动作（`<whole-mute />`，需群管权限）"),
    essence: Schema.boolean().default(false).description("启用精华消息动作（`<essence />`，需群管权限）"),
    setCard: Schema.boolean().default(false).description("启用修改群名片动作（`<set-card />`）"),
    setTitle: Schema.boolean().default(false).description("启用设置专属头衔动作（`<set-title />`，需群主权限）"),
    kick: Schema.boolean().default(false).description("启用踢出群成员动作（`<kick />`，高危，需群管权限）"),
  })
    .default(defaultConfig().actions)
    .description("声明式动作开关"),
  events: Schema.object({
    nudge: Schema.boolean().default(true).description("记录戳一戳事件到历史时间线（`<nudge />`）"),
    wakeOnNudge: Schema.boolean().default(true).description("机器人自己被戳时自动唤醒回应"),
    nudgeWakeCooldownSeconds: Schema.natural()
      .default(0)
      .description("被戳唤醒额外冷却时间（秒，默认 0 表示与 @ 一致仅通过对话防抖合并；大于 0 时在防抖回合结束后冷却期内仅记入历史不开启新回合）"),
    recall: Schema.boolean().default(true).description("记录撤回消息事件到历史时间线（`<recall />`）"),
    reaction: Schema.boolean().default(true).description("记录群消息表情回应事件到历史时间线（`<reaction />`）"),
    mute: Schema.boolean().default(true).description("记录成员禁言/解禁事件到历史时间线（`<mute />`）"),
    wholeMute: Schema.boolean().default(true).description("记录全员禁言事件到历史时间线（`<whole-mute />`）"),
    essence: Schema.boolean().default(true).description("记录精华消息变更事件到历史时间线（`<essence />`）"),
    memberChange: Schema.boolean()
      .default(true)
      .description("记录群成员进退群事件（`<member-join />` / `<member-leave />`）"),
    wakeOnMemberJoin: Schema.boolean().default(false).description("有新成员入群时唤醒角色迎新"),
  })
    .default(defaultConfig().events)
    .description("Milky 入站事件桥接"),
  tools: Schema.object({
    memberInfo: Schema.boolean().default(true).description("启用群成员/用户资料查询工具（milky-member-info）"),
    groupInfo: Schema.boolean().default(true).description("启用群信息/公告/精华查询工具（milky-group-info）"),
    forwardRead: Schema.boolean().default(true).description("启用合并转发消息读取工具（milky-forward-read）"),
  })
    .default(defaultConfig().tools)
    .description("只读查询工具"),
  safety: Schema.object({
    maxMuteSeconds: Schema.natural()
      .min(1)
      .max(2_592_000)
      .default(600)
      .description("单次禁言允许的最大时长（秒，默认 600 秒）"),
    maxLikeCount: Schema.natural()
      .min(1)
      .max(20)
      .default(10)
      .description("单次名片点赞允许的最大次数（默认 10 次）"),
    recallAllowOthers: Schema.boolean()
      .default(false)
      .description("是否允许撤回他人消息（关闭时仅允许撤回机器人自己发的消息；开启后仍需群管权限）"),
    protectedUsers: Schema.array(Schema.string())
      .default([])
      .description("受保护用户 UID 列表（禁止对其执行禁言、踢出、改名片或撤回其消息）"),
  })
    .default(defaultConfig().safety)
    .description("安全护栏"),
})
