import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
  isFriendReadonlyRequestAllowed,
  isFriendReadonlyJsonPostPath,
} from '@/lib/friend-readonly-policy'
import { triggerDiscoveryApiUrl } from '@/lib/trigger-discovery-contract'

assert.equal(isFriendReadonlyRequestAllowed('GET', '/stock/6098'), true)
assert.equal(isFriendReadonlyRequestAllowed('POST', '/api/integrated-screener'), true)
assert.equal(isFriendReadonlyRequestAllowed('POST', '/api/trigger-discovery/search'), true)
assert.equal(isFriendReadonlyRequestAllowed('POST', '/api/trigger-discovery/search?area=us'), true)
assert.equal(isFriendReadonlyRequestAllowed('POST', '/api/trigger-discovery/mini-charts?area=us'), true)
assert.equal(isFriendReadonlyRequestAllowed('POST', '/api/trigger-discovery/saved?area=us'), false)
assert.equal(isFriendReadonlyRequestAllowed('POST', '/api/us/trigger-discovery/search'), false, 'the old US paths were removed')
assert.equal(isFriendReadonlyRequestAllowed('POST', '/api/trade/scenarios'), false)
assert.equal(isFriendReadonlyRequestAllowed('PATCH', '/api/integrated-screener/saved/example'), false)
assert.equal(isFriendReadonlyRequestAllowed('GET', '/admin/db'), false)
assert.equal(isFriendReadonlyRequestAllowed('GET', '/large-holders/admin/entities'), false)
assert.equal(isFriendReadonlyJsonPostPath('/api/integrated-screener/interpret'), false)

const layout = fs.readFileSync('app/layout.tsx', 'utf8')
const boundary = fs.readFileSync('components/layout/FriendReadonlyAccessBoundary.tsx', 'utf8')
const scenarioRoute = fs.readFileSync('app/api/stock-scenario-projections/[ticker]/route.ts', 'utf8')
const backtestRoute = fs.readFileSync('app/api/backtest/detail/route.ts', 'utf8')
const usTriggerClient = fs.readFileSync('components/explore/trigger/UsTriggerDiscoveryClient.tsx', 'utf8')

assert.match(layout, /x-stockboard-access-mode/)
assert.match(layout, /FriendReadonlyAccessBoundary/)
assert.doesNotMatch(layout, /AssistantDrawer/, 'the AI drawer was removed on 12/20')
assert.match(boundary, /閲覧専用/)
assert.match(boundary, /window\.fetch/)
assert.match(scenarioRoute, /const llmEnabled = !friendReadonly/)
assert.match(backtestRoute, /friendReadonly\s*\? fallbackComment/)
assert.match(usTriggerClient, /fetch\(triggerDiscoveryApiUrl\('search', 'US'\)/)
assert.match(usTriggerClient, /fetch\(triggerDiscoveryApiUrl\('mini-charts', 'US'\)/)
assert.equal(triggerDiscoveryApiUrl('search', 'US'), '/api/trigger-discovery/search?area=us')
assert.equal(triggerDiscoveryApiUrl('mini-charts', 'US'), '/api/trigger-discovery/mini-charts?area=us')

console.log('friend read-only UI: PASS (mode visible, read transports usable, writes blocked)')
