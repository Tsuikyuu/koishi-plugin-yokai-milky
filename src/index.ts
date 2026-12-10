import type { Context } from "koishi"
import type {} from "koishi-plugin-yokai"
import { buildMilkyActions } from "./actions"
import { Config } from "./config"
import { createMilkyContextProvider } from "./context"
import { buildMilkyElements } from "./elements"
import { bindMilkyInternalSessionListener, buildMilkyEventDeclarations, createMilkyEventBridge } from "./events"
import { resolveOnlineMilkyBot } from "./milky/client"
import { createGroupRoleCache } from "./milky/roles"
import { buildMilkyTools } from "./tools"

export { Config } from "./config"
export const name = "yokai-milky"
export const inject = ["yokai"]
export const usage = "为 koishi-plugin-yokai 提供 Milky 协议互动、群管动作、入站事件时间线与只读查询工具。"

export function apply(ctx: Context, config: Config) {
  const getBot = () => resolveOnlineMilkyBot(ctx)
  const roleCache = createGroupRoleCache(getBot)

  const actions = buildMilkyActions(config, getBot, roleCache)
  if (actions.length > 0) {
    ctx.yokai.registerActions(actions)
  }

  const events = buildMilkyEventDeclarations(config)
  if (events.length > 0) {
    ctx.yokai.registerEvents(events)
  }

  const elements = buildMilkyElements(config)
  if (elements.length > 0) {
    ctx.yokai.registerElements(elements)
  }

  const tools = buildMilkyTools(config, getBot)
  if (tools.length > 0) {
    ctx.yokai.registerTools(tools)
  }

  ctx.yokai.registerContext(createMilkyContextProvider(roleCache))

  const bridge = createMilkyEventBridge(config, (event) => ctx.yokai.emitEvent(event), roleCache)
  bindMilkyInternalSessionListener(ctx, bridge)

  ctx.on("dispose", () => {
    roleCache.clear()
  })
}
