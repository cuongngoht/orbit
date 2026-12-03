# Floor performance: 0.8.2, illustrated

The floor (#/office/workforce), the illustrated floor (a person's choice), at 1440×900, light, 10 s per size, headless Chromium on this host (2026-12-03T04:56:14.044Z). A third of the employees have a run executing.

| Employees | Script ms/s | Task ms/s | Layout ms/s | Style ms/s | Long tasks | Longest (ms) | Frames | Frame p50 (ms) | Frame p95 (ms) | Frames > 50 ms | DOM nodes | Console errors |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 10 | 50 | 354 | 53 | 36 | 0 | 0 | 599 | 16.7 | 16.8 | 0 | 1482 | 0 |
| 50 | 134 | 809 | 115 | 87 | 0 | 0 | 583 | 16.7 | 16.8 | 0 | 5018 | 0 |
| 100 | 234 | 996 | 159 | 121 | 1 | 50 | 412 | 16.7 | 50 | 19 | 9399 | 0 |
| 200 | 242 | 987 | 156 | 118 | 2 | 65 | 416 | 16.7 | 50.1 | 24 | 10071 | 0 |
