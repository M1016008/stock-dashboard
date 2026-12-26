// 「MA 接近 › 条件トリガー」の日本株（/explore/ma?view=trigger）。もとの /trigger-discovery。
import { getTriggerDiscoveryOptions } from '@/lib/server/trigger-discovery-options'
import { TriggerDiscoveryClient } from './TriggerDiscoveryClient'

export async function JpTriggerDiscovery() {
  const options = await getTriggerDiscoveryOptions()
  return <TriggerDiscoveryClient options={options} />
}
