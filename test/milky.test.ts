import assert from "node:assert/strict"
import test from "node:test"
import { h } from "koishi"
import type { ActionExecutionContext, ChannelEventInput, ToolCallContext } from "koishi-plugin-yokai"

const defaultCharacterId = "default" as ActionExecutionContext["characterId"]
import { buildMilkyActions } from "../src/actions"
import { defaultConfig, type Config } from "../src/config"
import { createMilkyContextProvider } from "../src/context"
import { buildMilkyElements } from "../src/elements"
import { buildMilkyEventDeclarations, createMilkyEventBridge } from "../src/events"
import type { MilkyBotHandle, MilkyGroupRole, MilkyInternal } from "../src/milky/client"
import { decodeMilkyMessageId, encodeMilkyMessageId, parseChannelScene } from "../src/milky/ids"
import { formatReactionForHistory, resolveReactionInput } from "../src/milky/reactions"
import { canModerateRole, createGroupRoleCache } from "../src/milky/roles"
import { buildMilkyTools, summarizeSegments } from "../src/tools"

const makeConfig = (override?: {
  readonly actions?: Partial<Config["actions"]>
  readonly events?: Partial<Config["events"]>
  readonly tools?: Partial<Config["tools"]>
  readonly safety?: Partial<Config["safety"]>
}): Config => {
  const base = defaultConfig()
  return {
    actions: { ...base.actions, ...override?.actions },
    events: { ...base.events, ...override?.events },
    tools: { ...base.tools, ...override?.tools },
    safety: { ...base.safety, ...override?.safety },
  }
}

interface MockCall {
  readonly method: string
  readonly args: ReadonlyArray<unknown>
}

const createMockBot = (
  roles: Readonly<Record<string, MilkyGroupRole>>,
  messageSenders: Readonly<Record<number, number>> = {},
) => {
  const calls: MockCall[] = []
  const internal: MilkyInternal = {
    sendGroupNudge: async (group_id, user_id) => {
      calls.push({ method: "sendGroupNudge", args: [group_id, user_id] })
    },
    sendFriendNudge: async (user_id, is_self) => {
      calls.push({ method: "sendFriendNudge", args: [user_id, is_self] })
    },
    sendGroupMessageReaction: async (group_id, message_seq, reaction, reaction_type, is_add) => {
      calls.push({ method: "sendGroupMessageReaction", args: [group_id, message_seq, reaction, reaction_type, is_add] })
    },
    recallGroupMessage: async (group_id, message_seq) => {
      calls.push({ method: "recallGroupMessage", args: [group_id, message_seq] })
    },
    recallPrivateMessage: async (user_id, message_seq) => {
      calls.push({ method: "recallPrivateMessage", args: [user_id, message_seq] })
    },
    sendProfileLike: async (user_id, count) => {
      calls.push({ method: "sendProfileLike", args: [user_id, count] })
    },
    setGroupMemberMute: async (group_id, user_id, duration) => {
      calls.push({ method: "setGroupMemberMute", args: [group_id, user_id, duration] })
    },
    setGroupWholeMute: async (group_id, is_mute) => {
      calls.push({ method: "setGroupWholeMute", args: [group_id, is_mute] })
    },
    setGroupEssenceMessage: async (group_id, message_seq, is_set) => {
      calls.push({ method: "setGroupEssenceMessage", args: [group_id, message_seq, is_set] })
    },
    setGroupMemberCard: async (group_id, user_id, card) => {
      calls.push({ method: "setGroupMemberCard", args: [group_id, user_id, card] })
    },
    setGroupMemberSpecialTitle: async (group_id, user_id, special_title) => {
      calls.push({ method: "setGroupMemberSpecialTitle", args: [group_id, user_id, special_title] })
    },
    kickGroupMember: async (group_id, user_id, reject_add_request) => {
      calls.push({ method: "kickGroupMember", args: [group_id, user_id, reject_add_request] })
    },
    getMessage: async (scene, peer_id, message_seq) => ({
      message: {
        message_scene: scene,
        peer_id,
        message_seq,
        sender_id: messageSenders[message_seq] ?? 10001,
        time: 1_700_000_000,
      },
    }),
    getGroupMemberInfo: async (group_id, user_id) => {
      calls.push({ method: "getGroupMemberInfo", args: [group_id, user_id] })
      return {
        member: {
          user_id,
          nickname: `user-${user_id}`,
          sex: "unknown",
          group_id,
          card: `card-${user_id}`,
          title: "",
          level: 10,
          role: roles[String(user_id)] ?? "member",
          join_time: 1_600_000_000,
          last_sent_time: 1_700_000_000,
          shut_up_end_time: null,
        },
      }
    },
    getGroupMemberList: async (group_id) => ({
      members: Object.entries(roles).map(([uid, role]) => ({
        user_id: Number(uid),
        nickname: `user-${uid}`,
        sex: "unknown",
        group_id,
        card: `card-${uid}`,
        title: "",
        level: 10,
        role,
        join_time: 1_600_000_000,
        last_sent_time: 1_700_000_000,
        shut_up_end_time: null,
      })),
    }),
    getUserProfile: async (user_id) => ({
      nickname: `profile-${user_id}`,
      qid: "",
      age: 18,
      sex: "female",
      remark: "",
      bio: "hello",
      level: 20,
      country: "",
      city: "",
      school: "",
    }),
    getGroupInfo: async (group_id) => ({
      group: {
        group_id,
        group_name: "测试群",
        member_count: 12,
        max_member_count: 200,
        remark: "",
        created_time: 1_600_000_000,
        description: "群简介",
        question: "",
        announcement: "置顶公告",
      },
    }),
    getGroupAnnouncements: async () => ({
      announcements: [{ announcement_id: "a1", user_id: 10001, time: 1_700_000_000, content: "公告正文" }],
    }),
    getGroupEssenceMessages: async () => ({
      messages: [
        {
          message_seq: 42,
          sender_id: 20001,
          sender_name: "群友",
          operator_id: 10001,
          operator_name: "管理员",
          operation_time: 1_700_000_000,
        },
      ],
      is_end: true,
    }),
    getForwardedMessages: async () => ({
      messages: [
        {
          sender_name: "张三",
          time: 1_700_000_000,
          segments: [{ type: "text", data: { text: "转发正文" } }],
        },
      ],
    }),
  }
  const bot: MilkyBotHandle = { selfId: "10001", internal }
  return { bot, calls }
}

test("Milky ID codecs round-trip 96-bit message IDs and parse channel scenes", () => {
  const groupMsgId = encodeMilkyMessageId("group", 987654, 42)
  assert.deepEqual(decodeMilkyMessageId(groupMsgId), { scene: "group", peerId: 987654, messageSeq: 42 })

  const friendMsgId = encodeMilkyMessageId("friend", 123456, 7)
  assert.deepEqual(decodeMilkyMessageId(friendMsgId), { scene: "friend", peerId: 123456, messageSeq: 7 })

  assert.equal(decodeMilkyMessageId("invalid"), undefined)
  assert.deepEqual(parseChannelScene("987654"), { scene: "group", peerId: 987654 })
  assert.deepEqual(parseChannelScene("private:123456"), { scene: "friend", peerId: 123456 })
  assert.equal(parseChannelScene("not-a-number"), undefined)
})

test("GroupRoleCache caches bot role, invalidates on demand, and enforces role hierarchy", async () => {
  let currentMs = 1000
  const { bot, calls } = createMockBot({ "10001": "admin" })
  const cache = createGroupRoleCache(() => bot, 60_000, () => currentMs)

  assert.equal(await cache.getBotRole(888), "admin")
  assert.equal(await cache.getBotRole(888), "admin")
  assert.equal(calls.filter((c) => c.method === "getGroupMemberInfo").length, 1)

  cache.invalidate(888)
  assert.equal(cache.peekBotRole(888), undefined)
  assert.equal(await cache.getBotRole(888), "admin")
  assert.equal(calls.filter((c) => c.method === "getGroupMemberInfo").length, 2)

  currentMs += 61_000
  assert.equal(cache.peekBotRole(888), undefined)

  assert.equal(canModerateRole("owner", "admin"), true)
  assert.equal(canModerateRole("owner", "owner"), false)
  assert.equal(canModerateRole("admin", "member"), true)
  assert.equal(canModerateRole("admin", "admin"), false)
  assert.equal(canModerateRole("member", "member"), false)
})

test("Milky actions enforce safety guardrails, role permissions, and execute Milky APIs", async () => {
  const groupId = 55555
  const botMsgId = encodeMilkyMessageId("group", groupId, 10)
  const otherMsgId = encodeMilkyMessageId("group", groupId, 11)
  const protectedMsgId = encodeMilkyMessageId("group", groupId, 12)
  const { bot, calls } = createMockBot(
    { "10001": "admin", "20001": "member", "20002": "admin", "99999": "member" },
    { 10: 10001, 11: 20001, 12: 99999 },
  )
  const roleCache = createGroupRoleCache(() => bot)
  await roleCache.getBotRole(groupId)

  const config = makeConfig({
    actions: { mute: true, wholeMute: true, essence: true, setCard: true, setTitle: true, kick: true },
    safety: { maxMuteSeconds: 300, recallAllowOthers: false, protectedUsers: ["99999"] },
  })
  const actions = new Map(buildMilkyActions(config, () => bot, roleCache).map((item) => [item.name, item]))

  const ctx: ActionExecutionContext = {
    characterId: defaultCharacterId,
    channel: { platform: "milky", channelId: String(groupId) },
    direct: false,
    messageIds: new Set([botMsgId, otherMsgId, protectedMsgId]),
    participantIds: new Set(["10001", "20001", "20002", "99999"]),
    readAttachment: () => undefined,
  }

  // Nudge & react
  const nudge = actions.get("nudge")
  assert.ok(nudge !== undefined)
  assert.equal(nudge.validate?.({ type: "custom", name: "nudge", attributes: { user: "20001" }, text: "" }, ctx), undefined)
  await nudge.execute({ type: "custom", name: "nudge", attributes: { user: "20001" }, text: "" }, ctx)
  assert.deepEqual(calls.at(-1), { method: "sendGroupNudge", args: [groupId, 20001] })

  const react = actions.get("react")
  assert.ok(react !== undefined)
  assert.ok(react.prompt.includes("face|76(赞)"))
  assert.ok(react.prompt.includes("👍"))
  await react.execute({ type: "custom", name: "react", attributes: { message: otherMsgId, emoji: "76" }, text: "" }, ctx)
  assert.deepEqual(calls.at(-1), { method: "sendGroupMessageReaction", args: [groupId, 11, "76", "face", true] })
  await react.execute({ type: "custom", name: "react", attributes: { message: otherMsgId, emoji: "👍" }, text: "" }, ctx)
  assert.deepEqual(calls.at(-1), { method: "sendGroupMessageReaction", args: [groupId, 11, "128077", "emoji", true] })
  assert.match(
    react.validate?.({ type: "custom", name: "react", attributes: { message: otherMsgId, emoji: "not-valid" }, text: "" }, ctx) ?? "",
    /格式无效/,
  )
  assert.deepEqual(resolveReactionInput("❤️"), { reaction: "10084", reactionType: "emoji" })
  assert.deepEqual(resolveReactionInput("doge"), { reaction: "179", reactionType: "face" })
  assert.equal(formatReactionForHistory("face", "76"), "face|76(赞)")
  assert.equal(formatReactionForHistory("emoji", "128077"), "emoji|128077(👍)")
  // 入站回应的只读回显可反查全量词表（含 QQNT 新表情），出站名称解析仍只认受限预设
  assert.equal(formatReactionForHistory("face", "21"), "face|21(可爱)")
  assert.equal(formatReactionForHistory("face", "354"), "face|354(尊嘟假嘟)")
  assert.equal(formatReactionForHistory("face", "99999"), "face|99999")
  assert.equal(resolveReactionInput("可爱"), undefined)
  assert.equal(resolveReactionInput("尊嘟假嘟"), undefined)

  // Recall: self allowed, other blocked when recallAllowOthers is false
  const recall = actions.get("recall")
  assert.ok(recall !== undefined)
  await recall.execute({ type: "custom", name: "recall", attributes: { message: botMsgId }, text: "" }, ctx)
  assert.deepEqual(calls.at(-1), { method: "recallGroupMessage", args: [groupId, 10] })
  await assert.rejects(
    Promise.resolve(recall.execute({ type: "custom", name: "recall", attributes: { message: otherMsgId }, text: "" }, ctx)),
    /仅允许撤回机器人自己/,
  )

  // Mute: duration cap, protected user, admin-vs-admin hierarchy, and valid member mute
  const mute = actions.get("mute")
  assert.ok(mute !== undefined)
  assert.match(
    mute.validate?.({ type: "custom", name: "mute", attributes: { user: "20001", seconds: "600" }, text: "" }, ctx) ?? "",
    /0 到 300/,
  )
  assert.match(
    mute.validate?.({ type: "custom", name: "mute", attributes: { user: "99999", seconds: "60" }, text: "" }, ctx) ?? "",
    /保护名单/,
  )
  await assert.rejects(
    Promise.resolve(mute.execute({ type: "custom", name: "mute", attributes: { user: "20002", seconds: "60" }, text: "" }, ctx)),
    /权限不足/,
  )
  await mute.execute({ type: "custom", name: "mute", attributes: { user: "20001", seconds: "60" }, text: "" }, ctx)
  assert.deepEqual(calls.at(-1), { method: "setGroupMemberMute", args: [groupId, 20001, 60] })

  // Set-title requires owner
  const setTitle = actions.get("set-title")
  assert.ok(setTitle !== undefined)
  assert.match(
    setTitle.validate?.({ type: "custom", name: "set-title", attributes: { user: "20001", title: "大佬" }, text: "" }, ctx) ?? "",
    /群主/,
  )
})

test("Milky event bridge emits declared events, respects nudge wake cooldown, and invalidates role cache on admin change", async () => {
  let currentMs = 10_000
  const { bot } = createMockBot({ "10001": "admin" })
  const roleCache = createGroupRoleCache(() => bot, 60_000, () => currentMs)
  await roleCache.getBotRole(777)
  assert.equal(roleCache.peekBotRole(777), "admin")

  const emitted: ChannelEventInput[] = []
  const config = makeConfig({ events: { nudgeWakeCooldownSeconds: 30 } })
  const declarations = buildMilkyEventDeclarations(config)
  assert.ok(declarations.some((item) => item.name === "nudge"))
  assert.ok(declarations.some((item) => item.name === "recall"))

  const bridge = createMilkyEventBridge(
    config,
    async (event) => {
      emitted.push(event)
      return true
    },
    roleCache,
    () => currentMs,
  )

  // Group nudge targeting bot wakes on first hit, cools down on second, wakes again after 30s
  await bridge.handleInternalEvent(
    "milky/group-nudge",
    "10001",
    { group_id: 777, sender_id: 20001, receiver_id: 10001, display_action: "拍了拍", display_suffix: "头" },
    10_000,
  )
  await bridge.handleInternalEvent(
    "milky/group-nudge",
    "10001",
    { group_id: 777, sender_id: 20001, receiver_id: 10001, display_action: "拍了拍", display_suffix: "" },
    15_000,
  )
  await bridge.handleInternalEvent(
    "milky/group-nudge",
    "10001",
    { group_id: 777, sender_id: 20001, receiver_id: 10001, display_action: "拍了拍", display_suffix: "" },
    45_000,
  )
  // Nudging another member does not wake
  await bridge.handleInternalEvent(
    "milky/group-nudge",
    "10001",
    { group_id: 777, sender_id: 20001, receiver_id: 20002, display_action: "拍了拍", display_suffix: "" },
    50_000,
  )

  assert.equal(emitted.length, 4)
  assert.equal(emitted[0]?.wake, true)
  assert.equal(emitted[1]?.wake, undefined)
  assert.equal(emitted[2]?.wake, true)
  assert.equal(emitted[3]?.wake, undefined)

  // Admin change invalidates role cache
  await bridge.handleInternalEvent("milky/group-admin-change", "10001", { group_id: 777, user_id: 10001, operator_id: 1, is_set: false })
  assert.equal(roleCache.peekBotRole(777), undefined)
})

test("Milky tools and context provider handle milky and non-milky channels cleanly", async () => {
  const { bot } = createMockBot({ "10000": "owner", "10001": "admin", "20001": "member", "20002": "admin" })
  const roleCache = createGroupRoleCache(() => bot)
  const config = makeConfig()
  const tools = new Map(buildMilkyTools(config, () => bot).map((t) => [t.definition.name, t]))

  const milkyGroupCtx: ToolCallContext = {
    characterId: defaultCharacterId,
    channel: { platform: "milky", channelId: "888" },
    direct: false,
    triggerType: "message",
    readInboundImage: () => undefined,
  }
  const otherPlatformCtx: ToolCallContext = {
    ...milkyGroupCtx,
    channel: { platform: "onebot", channelId: "888" },
  }

  const memberTool = tools.get("milky-member-info")
  assert.ok(memberTool !== undefined)
  const memberRes = await memberTool.execute({ userId: "20001" }, milkyGroupCtx)
  assert.equal(memberRes.ok, true)
  assert.ok(memberRes.content.includes(`"card":"card-20001"`))

  const nonMilkyRes = await memberTool.execute({ userId: "20001" }, otherPlatformCtx)
  assert.equal(nonMilkyRes.ok, false)

  const groupTool = tools.get("milky-group-info")
  assert.ok(groupTool !== undefined)
  const groupRes = await groupTool.execute({ includeAnnouncements: true, includeEssence: true }, milkyGroupCtx)
  assert.equal(groupRes.ok, true)
  assert.ok(groupRes.content.includes("测试群"))
  assert.ok(groupRes.content.includes("公告正文"))

  const forwardTool = tools.get("milky-forward-read")
  assert.ok(forwardTool !== undefined)
  const forwardRes = await forwardTool.execute({ forwardId: "fwd-1" }, milkyGroupCtx)
  assert.equal(forwardRes.ok, true)
  assert.ok(forwardRes.content.includes("转发正文"))

  const contextProvider = createMilkyContextProvider(roleCache)
  assert.deepEqual(
    await contextProvider({ characterId: defaultCharacterId, channel: { platform: "milky", channelId: "888" }, direct: false }),
    [{ content: `<milky-channel scene="group" role="admin" owner="10000" admins="10001,20002" />` }],
  )
  assert.deepEqual(
    await contextProvider({ characterId: defaultCharacterId, channel: { platform: "onebot", channelId: "888" }, direct: false }),
    [],
  )
})

test("Milky forward element parser preserves <forward> semantics, extracts raw preview, and formats nested forwarded segments", async () => {
  const enabledElements = buildMilkyElements(makeConfig({ tools: { forwardRead: true } }))
  const disabledElements = buildMilkyElements(makeConfig({ tools: { forwardRead: false } }))
  const forwardSpec = enabledElements[0]
  assert.ok(forwardSpec !== undefined)
  assert.equal(forwardSpec.name, "forward")
  assert.ok(forwardSpec.prompt.includes("milky-forward-read"))
  assert.ok(!disabledElements[0]?.prompt.includes("milky-forward-read"))

  const el = h("milky:forward", {
    forwardId: "fwd-abc",
    title: "群聊的聊天记录",
    summary: "查看2条转发消息",
  })

  // History sync (no rawEvent): parses forward_id, title, summary from element attrs
  assert.deepEqual(forwardSpec.parse(el, { platform: "milky", channelId: "888" }), {
    attributes: {
      forward_id: "fwd-abc",
      title: "群聊的聊天记录",
      summary: "查看2条转发消息",
    },
  })

  // Realtime session (with Milky rawEvent): also extracts preview lines matching forward_id
  assert.deepEqual(
    forwardSpec.parse(el, {
      platform: "milky",
      channelId: "888",
      rawEvent: {
        event_type: "message_receive",
        data: {
          segments: [
            {
              type: "forward",
              data: {
                forward_id: "fwd-other",
                title: "别的记录",
                preview: ["不应命中"],
                summary: "查看1条转发消息",
              },
            },
            {
              type: "forward",
              data: {
                forward_id: "fwd-abc",
                title: "群聊的聊天记录",
                preview: ["张三: 今晚开黑吗", "李四: 来！"],
                summary: "查看2条转发消息",
              },
            },
          ],
        },
      },
    }),
    {
      attributes: {
        forward_id: "fwd-abc",
        title: "群聊的聊天记录",
        summary: "查看2条转发消息",
      },
      text: "张三: 今晚开黑吗\n李四: 来！",
    },
  )

  // Non-milky or empty element returns undefined
  assert.equal(forwardSpec.parse(el, { platform: "onebot", channelId: "888" }), undefined)
  assert.equal(forwardSpec.parse(h("milky:forward", {}), { platform: "milky", channelId: "888" }), undefined)

  // summarizeSegments formats nested forward_id and rich Milky segment types
  const summaryText = summarizeSegments([
    { type: "text", data: { text: "看这个 " } },
    { type: "mention", data: { user_id: 20001, name: "张三" } },
    { type: "text", data: { text: " " } },
    { type: "mention_all", data: {} },
    { type: "face", data: { face_id: "179" } },
    { type: "face", data: { face_id: "21" } },
    { type: "face", data: { face_id: "514" } },
    { type: "face", data: { face_id: "99999" } },
    { type: "image", data: { sub_type: "sticker", summary: "" } },
    { type: "file", data: { file_name: "日志.txt" } },
    { type: "record", data: {} },
    { type: "video", data: {} },
    { type: "forward", data: { forward_id: "fwd-nested-9", title: "子聊天记录" } },
  ])
  assert.equal(
    summaryText,
    "看这个 @张三 @全体成员[表情:doge][表情:可爱][表情:王者连招][表情:99999][表情包][文件:日志.txt][语音][视频][子聊天记录｜forward_id=fwd-nested-9]",
  )

  // milky-forward-read returns soft error when backend RPC throws
  const failingBot: MilkyBotHandle = {
    ...createMockBot({}).bot,
    internal: {
      ...createMockBot({}).bot.internal,
      getForwardedMessages: async () => {
        throw new Error("forward expired")
      },
    },
  }
  const forwardTool = buildMilkyTools(makeConfig(), () => failingBot).find(
    (item) => item.definition.name === "milky-forward-read",
  )
  assert.ok(forwardTool !== undefined)
  const failedRes = await forwardTool.execute(
    { forwardId: "fwd-expired" },
    {
      characterId: defaultCharacterId,
      channel: { platform: "milky", channelId: "888" },
      direct: false,
      triggerType: "message",
      readInboundImage: () => undefined,
    },
  )
  assert.equal(failedRes.ok, false)
  assert.ok(failedRes.content.includes("forward_read_failed"))
})
