import { getFaceName } from "koishi-plugin-adapter-milky"

// QQ 系统表情（黄脸）名称反查；直接复用 adapter-milky 内置的 QFace/QQNT 词表。
// 仅用于只读展示，不作为贴表情回应的可用候选集。
export const faceName = (faceId: string): string | undefined => getFaceName(faceId)
