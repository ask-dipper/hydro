import { endSessions } from '@dipper/identity'
import {
  name,
  object,
  operation,
  Refusal,
  requireAccess,
  rows,
  Type,
  activeAdmins,
} from '@dipper/kernel'
import { closeRestricted } from '@dipper/conversation'
import { suspendWork } from '@dipper/work'

const person = object({ person: name })
const subject = object({ name, identity_id: Type.String(), active: Type.Boolean() })

function manage(action: 'suspend' | 'activate' | 'revoke', reviewer?: string) {
  const op = 'person.' + action
  return operation({
    name: op,
    effect: 'write',
    exclusive: true,
    input: person,
    output: person,
    async authorize({ person, workspace, tx }, { person: who }) {
      const target = 'person/' + who
      if (reviewer) requireAccess(person === reviewer && who !== reviewer)
      requireAccess(
        workspace.inGroup(person, 'group/admins') || (action === 'revoke' && who === person),
      )
      if (workspace.policies(op, target).length) throw new Refusal('blocked')
      const [record] = await rows(
        tx,
        subject,
        'select name,identity_id,active from person where name=$1',
        [who],
      )
      requireAccess(record !== undefined)
      return { target, record, admin: workspace.inGroup(who, 'group/admins') }
    },
    decision({ workspace }, input, plan) {
      return {
        action,
        ...input,
        administrator: plan.admin,
        active: plan.record.active,
        ends_sessions: action !== 'activate',
        revision: workspace.revision,
      }
    },
    async execute({ tx, workspace }, input, { record, admin }) {
      if (
        action === 'suspend' &&
        record.active &&
        admin &&
        (await activeAdmins(tx, workspace)).length === 1
      )
        throw new Refusal('last_admin')
      if (action !== 'activate') await endSessions(tx, record.identity_id)
      if (action !== 'revoke') {
        await tx.query('update person set active=$1 where name=$2', [
          action === 'activate',
          record.name,
        ])
        if (action === 'suspend') {
          await suspendWork(tx, record.name)
          await closeRestricted(tx, record.name)
        }
      }
      return input
    },
  })
}

export const people = [manage('revoke'), manage('suspend'), manage('activate')]

// During recovery the designated reviewer is the only sign-in. Do not
// allow self-lockout even if other administrators are listed as active.
export const suspendRestored = (reviewer: string) => manage('suspend', reviewer)
