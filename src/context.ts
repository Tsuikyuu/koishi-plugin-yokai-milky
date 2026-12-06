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
  const [role, managers] = await Promise.all([
    roleCache.getBotRole(scene.peerId),
    roleCache.getGroupManagers(scene.peerId),
  ])
  const attrs = [
    `scene="group"`,
    ...(role === undefined ? [] : [`role="${role}"`]),
    ...(managers?.owner === undefined ? [] : [`owner="${managers.owner}"`]),
    ...(managers !== undefined && managers.admins.length > 0 ? [`admins="${managers.admins.join(",")}"`] : []),
  ].join(" ")
  return [{ content: `<milky-channel ${attrs} />` }]
}
