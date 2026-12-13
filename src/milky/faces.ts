import { get } from "qface"

// QQ 系统表情（黄脸）名称反查；词表来自 qface（工作区已用 QQNT 索引补全新表情）。
// 仅用于只读展示，不作为贴表情回应的可用候选集。
export const faceName = (faceId: string): string | undefined => {
  const description = get(faceId)?.QDes
  if (description === undefined) return undefined
  const name = description.replace(/^\//, "").trim()
  return name === "" ? undefined : name
}
