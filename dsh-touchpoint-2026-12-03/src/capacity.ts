/**
 * 能力树：名字按点分路径组织，每个前缀都是一个节点，根为 capacity。
 * ACTIVE 对外可调用；PASSIVE 对外不可调用、由发送方本地生成；FAMILY 只做分组。
 */
import type { JsonObject, JsonValue } from './protocol.ts'
import { TouchpointError, isJsonObject } from './protocol.ts'

export type CapabilityType = 'FAMILY' | 'ACTIVE' | 'PASSIVE'

export type CapacityFn = (input?: JsonValue) => JsonValue | Promise<JsonValue>

export interface CapacityNodeInit {
  name: string
  type: CapabilityType
  description?: string
  input?: JsonObject
  output?: JsonObject
  call?: CapacityFn
}

export class CapacityNode {
  readonly name: string
  readonly type: CapabilityType
  readonly description: string
  readonly input?: JsonObject
  readonly output?: JsonObject
  parent?: CapacityNode
  readonly children: CapacityNode[] = []
  private readonly fn?: CapacityFn

  constructor(init: CapacityNodeInit) {
    this.name = init.name
    this.type = init.type
    this.description = init.description ?? ''
    this.input = init.input
    this.output = init.output
    this.fn = init.call
  }

  async call(input?: JsonValue): Promise<JsonValue> {
    if (this.type === 'FAMILY') {
      throw new TouchpointError('unsupported', `capacity ${this.name} is a family, not callable`)
    }
    if (this.fn === undefined) {
      throw new TouchpointError('unsupported', `capacity ${this.name} has no callable handler`)
    }
    return await this.fn(input)
  }

  toJson(): JsonObject {
    const json: JsonObject = {
      name: this.name,
      description: this.description,
      type: this.type,
    }
    if (this.input !== undefined) json.input = this.input
    if (this.output !== undefined) json.output = this.output
    return json
  }
}

export class CapacityTree {
  readonly root: CapacityNode
  private readonly index = new Map<string, CapacityNode>()

  constructor() {
    this.root = new CapacityNode({ name: 'capacity', type: 'FAMILY', description: '能力树根节点' })
    this.index.set(this.root.name, this.root)
  }

  /** 加节点：点分路径的父节点必须已存在。 */
  add(node: CapacityNode): void {
    if (this.index.has(node.name)) {
      throw new TouchpointError('denied', `capacity ${node.name} already exists`)
    }
    const lastDot = node.name.lastIndexOf('.')
    const parentName = lastDot > 0 ? node.name.slice(0, lastDot) : 'capacity'
    const parent = this.index.get(parentName)
    if (parent === undefined) {
      throw new TouchpointError('invalid_input', `parent ${parentName} of ${node.name} not found`)
    }
    node.parent = parent
    parent.children.push(node)
    this.index.set(node.name, node)
  }

  resolve(name: string): CapacityNode | undefined {
    return this.index.get(name)
  }

  async call(name: string, input?: JsonValue): Promise<JsonValue> {
    const node = this.resolve(name)
    if (node === undefined) {
      throw new TouchpointError('capacity_not_found', `capacity ${name} not found`)
    }
    return await node.call(input)
  }

  /** name 为起始节点全路径（默认根），depth=1 只返回起始节点本身。 */
  list(name = 'capacity', depth = 1): CapacityNode[] {
    const start = this.resolve(name)
    if (start === undefined) return []
    const result: CapacityNode[] = []
    const walk = (node: CapacityNode, remaining: number): void => {
      result.push(node)
      if (remaining <= 1) return
      for (const child of node.children) walk(child, remaining - 1)
    }
    walk(start, Math.max(1, Math.floor(depth)))
    return result
  }
}

export const CAPACITY_LIST_INPUT: JsonObject = {
  type: 'object',
  properties: {
    name: { type: 'string', default: 'capacity', description: '起始节点全路径，如 capacity.l1' },
    depth: { type: 'integer', minimum: 1, default: 1 },
  },
  required: [],
  additionalProperties: false,
}

export const CAPACITY_LIST_OUTPUT: JsonObject = {
  type: 'object',
  properties: {
    capacities: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          description: { type: 'string' },
          type: { type: 'string', enum: ['FAMILY', 'ACTIVE', 'PASSIVE'] },
          input: { type: 'object' },
          output: { type: 'object' },
        },
        required: ['name', 'type'],
        additionalProperties: false,
      },
    },
  },
  required: ['capacities'],
  additionalProperties: false,
}

export const PERCEIVE_LIST_OUTPUT: JsonObject = {
  type: 'object',
  properties: {
    roles: { type: 'array', items: { type: 'object' } },
  },
  required: ['roles'],
  additionalProperties: false,
}

export const ROLE_ENTRY_SCHEMA: JsonObject = { type: 'object' }

export const CAPACITY_LIST_DESCRIPTION =
  '根据 name 和 depth 列出能力。需要看能力目录或能力详情时调用。可以先用 name=capacity、depth=2 拿到第一层，再按需查看细节。'

function parseListInput(input?: JsonValue): { name: string; depth: number } {
  if (!isJsonObject(input)) return { name: 'capacity', depth: 1 }
  const name = typeof input.name === 'string' ? input.name : 'capacity'
  const depth =
    typeof input.depth === 'number' && Number.isInteger(input.depth) && input.depth > 0 ? input.depth : 1
  return { name, depth }
}

/** 所有能力树默认存在 capacity.list：列能力目录与详情。 */
export function addCapacityList(tree: CapacityTree): CapacityNode {
  const node = new CapacityNode({
    name: 'capacity.list',
    type: 'ACTIVE',
    description: CAPACITY_LIST_DESCRIPTION,
    input: CAPACITY_LIST_INPUT,
    output: CAPACITY_LIST_OUTPUT,
    call: (input) => {
      const { name, depth } = parseListInput(input)
      return { capacities: tree.list(name, depth).map((item) => item.toJson()) }
    },
  })
  tree.add(node)
  return node
}

/** 所有能力树默认存在 capacity.perceive.online / offline：上下线通知，被动能力。 */
export function addPerceiveNodes(tree: CapacityTree): { online: CapacityNode; offline: CapacityNode } {
  tree.add(new CapacityNode({ name: 'capacity.perceive', type: 'FAMILY', description: '存在感知能力' }))
  const online = new CapacityNode({
    name: 'capacity.perceive.online',
    type: 'PASSIVE',
    description: '角色上线通知，由角色自身生成',
    output: ROLE_ENTRY_SCHEMA,
    call: (input) => input ?? {},
  })
  const offline = new CapacityNode({
    name: 'capacity.perceive.offline',
    type: 'PASSIVE',
    description: '角色下线通知，由角色自身生成',
    output: ROLE_ENTRY_SCHEMA,
    call: (input) => input ?? {},
  })
  tree.add(online)
  tree.add(offline)
  return { online, offline }
}

/** Server / Client 额外存在 capacity.perceive.list：列出当前 RoleRegistry。 */
export function addPerceiveList(tree: CapacityTree, listRoles: () => JsonValue): CapacityNode {
  const node = new CapacityNode({
    name: 'capacity.perceive.list',
    type: 'ACTIVE',
    description: '列出当前 RoleRegistry',
    output: PERCEIVE_LIST_OUTPUT,
    call: () => listRoles(),
  })
  tree.add(node)
  return node
}
