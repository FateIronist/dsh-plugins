/**
 * 角色：身份 + 元信息 + 代理链 + 状态 + 能力树。
 * 消息里只带 identity / meta / state / proxy，其余字段属于本地角色实例。
 */
import type { JsonObject, JsonValue, Meta, RoleIdentity, RoleRef, RoleState } from './protocol.ts'
import { TouchpointError } from './protocol.ts'
import { CapacityTree } from './capacity.ts'

export interface RoleInit {
  identity: RoleIdentity
  meta?: Meta
  proxy?: Role
  state?: RoleState
}

export class Role {
  readonly identity: RoleIdentity
  readonly meta: Meta
  readonly proxy?: Role
  state: RoleState
  readonly capacityTree = new CapacityTree()

  constructor(init: RoleInit) {
    this.identity = init.identity
    this.meta = { ...init.meta }
    this.proxy = init.proxy
    this.state = init.state ?? 'online'
  }

  toRef(): RoleRef {
    const ref: RoleRef = {
      identity: this.identity,
      meta: { ...this.meta },
      state: this.state,
    }
    if (this.proxy !== undefined) ref.proxy = this.proxy.toRef()
    return ref
  }

  online(): void {
    this.state = 'online'
  }

  offline(): void {
    this.state = 'offline'
  }

  call(capacityName: string, input?: JsonValue): Promise<JsonValue> {
    return this.capacityTree.call(capacityName, input)
  }
}

/** 角色条目：上下线通知与存在查询的标准输出。 */
export function roleEntry(role: Role): JsonObject {
  const meta: JsonObject = {}
  if (role.meta.id !== undefined) meta.id = role.meta.id
  if (role.meta.name !== undefined) meta.name = role.meta.name
  if (role.meta.description !== undefined) meta.description = role.meta.description
  if (role.meta.ip !== undefined) meta.ip = role.meta.ip
  if (role.meta.extra !== undefined) meta.extra = { ...role.meta.extra }

  const entry: JsonObject = {
    identity: role.identity,
    meta,
    state: role.state,
  }
  if (role.proxy !== undefined) entry.proxy = roleEntry(role.proxy)
  return entry
}

/** 角色必须有 meta.id 才能进入注册表、参与路由。 */
export function requireRoleId(role: Role): string {
  const id = role.meta.id
  if (id === undefined || id.length === 0) {
    throw new TouchpointError('invalid_input', `${role.identity} role requires meta.id`)
  }
  return id
}
