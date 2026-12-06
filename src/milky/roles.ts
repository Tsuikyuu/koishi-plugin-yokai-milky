import type { MilkyBotResolver, MilkyGroupRole } from "./client"
import { parsePositiveInt } from "./ids"

interface CachedRole {
  readonly role: MilkyGroupRole
  readonly expiresAt: number
}

export interface GroupManagersSnapshot {
  readonly owner?: string
  readonly admins: ReadonlyArray<string>
}

interface CachedManagers {
  readonly snapshot: GroupManagersSnapshot
  readonly expiresAt: number
}

export interface GroupRoleCache {
  readonly getBotRole: (groupId: number) => Promise<MilkyGroupRole | undefined>
  readonly peekBotRole: (groupId: number) => MilkyGroupRole | undefined
  readonly getMemberRole: (groupId: number, userId: number) => Promise<MilkyGroupRole | undefined>
  readonly getGroupManagers: (groupId: number) => Promise<GroupManagersSnapshot | undefined>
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
  const groupManagers = new Map<number, CachedManagers>()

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

  const getGroupManagers = async (groupId: number): Promise<GroupManagersSnapshot | undefined> => {
    const cached = groupManagers.get(groupId)
    if (cached !== undefined) {
      if (cached.expiresAt > now()) return cached.snapshot
      groupManagers.delete(groupId)
    }
    const bot = getBot()
    if (bot === undefined || typeof bot.internal.getGroupMemberList !== "function") return undefined
    try {
      const { members } = await bot.internal.getGroupMemberList(groupId)
      let owner: string | undefined
      const admins: string[] = []
      for (const member of members) {
        if (member.role === "owner") owner = String(member.user_id)
        else if (member.role === "admin") admins.push(String(member.user_id))
      }
      const snapshot: GroupManagersSnapshot = {
        ...(owner === undefined ? {} : { owner }),
        admins,
      }
      groupManagers.set(groupId, { snapshot, expiresAt: now() + ttlMs })
      return snapshot
    } catch {
      return undefined
    }
  }

  return {
    getBotRole,
    peekBotRole,
    getMemberRole,
    getGroupManagers,
    invalidate: (groupId) => {
      botRoles.delete(groupId)
      groupManagers.delete(groupId)
    },
    clear: () => {
      botRoles.clear()
      groupManagers.clear()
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
