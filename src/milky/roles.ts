import type { MilkyBotResolver, MilkyGroupRole } from "./client"
import { parsePositiveInt } from "./ids"

interface CachedRole {
  readonly role: MilkyGroupRole
  readonly expiresAt: number
}

export interface GroupRoleCache {
  readonly getBotRole: (groupId: number) => Promise<MilkyGroupRole | undefined>
  readonly peekBotRole: (groupId: number) => MilkyGroupRole | undefined
  readonly getMemberRole: (groupId: number, userId: number) => Promise<MilkyGroupRole | undefined>
  readonly invalidate: (groupId: number) => void
  readonly clear: () => void
}

const DefaultRoleTtlMs = 5 * 60 * 1000

export const createGroupRoleCache = (
  getBot: MilkyBotResolver,
  ttlMs: number = DefaultRoleTtlMs,
  now: () => number = () => Date.now(),
): GroupRoleCache => {
  const botRoles = new Map<number, CachedRole>()

  const peekBotRole = (groupId: number): MilkyGroupRole | undefined => {
    const cached = botRoles.get(groupId)
    if (cached === undefined) return undefined
    if (cached.expiresAt <= now()) {
      botRoles.delete(groupId)
      return undefined
    }
    return cached.role
  }

  const getMemberRole = async (groupId: number, userId: number): Promise<MilkyGroupRole | undefined> => {
    const bot = getBot()
    if (bot === undefined) return undefined
    try {
      const result = await bot.internal.getGroupMemberInfo(groupId, userId)
      return result.member.role
    } catch {
      return undefined
    }
  }

  const getBotRole = async (groupId: number): Promise<MilkyGroupRole | undefined> => {
    const cached = peekBotRole(groupId)
    if (cached !== undefined) return cached
    const bot = getBot()
    if (bot === undefined) return undefined
    const selfId = parsePositiveInt(bot.selfId)
    if (selfId === undefined) return undefined
    const role = await getMemberRole(groupId, selfId)
    if (role !== undefined) {
      botRoles.set(groupId, { role, expiresAt: now() + ttlMs })
    }
    return role
  }

  return {
    getBotRole,
    peekBotRole,
    getMemberRole,
    invalidate: (groupId) => {
      botRoles.delete(groupId)
    },
    clear: () => {
      botRoles.clear()
    },
  }
}

export const isGroupManager = (role: MilkyGroupRole | undefined): boolean =>
  role === "owner" || role === "admin"

export const canModerateRole = (
  botRole: MilkyGroupRole | undefined,
  targetRole: MilkyGroupRole | undefined,
): boolean => {
  if (botRole === "owner") return targetRole !== "owner"
  if (botRole === "admin") return targetRole === "member"
  return false
}
