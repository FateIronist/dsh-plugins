/**
 * 存在感知：id -> Role。
 * 注册钩子在写入前执行，销毁钩子在移除前执行；注册表本身不订阅、不推送。
 */
import { TouchpointError } from './protocol.ts'
import { requireRoleId, type Role } from './role.ts'

export type RoleHook = (role: Role) => void

export class RoleRegistry {
  private readonly roles = new Map<string, Role>()
  onRegister?: RoleHook
  onDispose?: RoleHook

  register(role: Role): void {
    const id = requireRoleId(role)
    if (this.roles.has(id)) {
      throw new TouchpointError('denied', `role ${id} already registered`)
    }
    this.onRegister?.(role)
    this.roles.set(id, role)
  }

  unregister(id: string): Role | undefined {
    const role = this.roles.get(id)
    if (role === undefined) return undefined
    this.onDispose?.(role)
    this.roles.delete(id)
    return role
  }

  get(id: string): Role | undefined {
    return this.roles.get(id)
  }

  list(): Role[] {
    return [...this.roles.values()]
  }
}
