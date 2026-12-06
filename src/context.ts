import type { ExtensionContextProvider } from "koishi-plugin-yokai"
import { parseChannelScene } from "./milky/ids"
import type { GroupRoleCache } from "./milky/roles"

export const createMilkyContextProvider = (roleCache: GroupRoleCache): ExtensionContextProvider => async (query) => {
  if (query.channel.platform !== "milky") return []
  if (query.direct) {
    return [{ content: `<milky-channel scene="friend" />` }]
  }
  const scene = parseChannelScene(query.channel.channelId)
  if (scene === undefined || scene.scene !== "group") return []
  const role = await roleCache.getBotRole(scene.peerId)
  if (role === undefined) {
    return [{ content: `<milky-channel scene="group" />` }]
  }
  return [{ content: `<milky-channel scene="group" role="${role}" />` }]
}
