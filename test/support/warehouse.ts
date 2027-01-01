import { generateKeyPairSync } from 'node:crypto'

export const settings = {
  host: 'fake-server.snowflakecomputing.com',
  account: 'FAKE-SERVER',
  user: 'UNRELATED_USER',
  privateKey: generateKeyPairSync('rsa', { modulusLength: 2048 })
    .privateKey.export({ type: 'pkcs8', format: 'pem' })
    .toString(),
  role: 'ONLY_THIS_ROLE',
  compute: 'TEST_COMPUTE',
}
export const probe = { database: 'PROBE_DB', schema: 'PROBE_SCHEMA', table: 'PROBE_TABLE' }
