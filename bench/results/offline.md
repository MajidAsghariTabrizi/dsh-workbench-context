# Offline benchmark — 2026-12-20T10:06:00.751Z

Gates: gold 30/30 · broken 30/30 · unseen 12/12 · caps 150/150 → **PASS**

| Selector | recall (mean) | forbidden disclosed (mean) | files | bytes |
|---|---|---|---|---|
| legacyScan8 | 0.1661 | 0.2667 | 1.5333 | 195.0667 |
| legacyScanAll | 1 | 1.2333 | 6.9667 | 917.2667 |
| newDefault | 1 | 0 | 5.5667 | 680.8 |

Latency (ms): new p50/p95 = 0.021/0.057; legacy scan-all p50/p95 = 0.006/0.016

Large workspace: {"files":1890,"dirs":305,"bytesRead":164005,"indexMs":57.3,"selectMs":6.74,"edgesConsidered":1503,"itemsRanked":1504,"evidenceFiles":8,"bytes":999,"partial":true,"heapDeltaMB":10.1,"definitionOk":true}

