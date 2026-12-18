# Algorithm Reference

| Algorithm | Time | Memory / Key | Boundary Safety | Traffic Shaping | Best For |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Fixed Window Counter** | O(1) | O(1) (~64 B) | Poor (up to 2× burst) | None | Coarse quotas, non-critical internal endpoints |
| **Sliding Window Log** | O(N) amortized | O(N) (64 B + 24 B/req) | Exact | None | Low-RPS strict compliance (auth, billing) |
| **Sliding Window Counter** | O(1) | O(1) (~80 B) | Good (approximate) | Low | High-scale edge gateways balancing RAM & accuracy |
| **Token Bucket** | O(1) | O(1) (~64 B) | Bounded by burst `b` | Low | General REST/GraphQL APIs allowing short bursts |
| **Leaky Bucket** | O(1) | O(1) meter (~64 B) | Excellent | High (paced) | Protecting fragile backends & webhook queues |
| **GCRA** | O(1) | O(1) (~56 B) | Exact (`T` + `τ`) | Configurable | Modern distributed gateways (Envoy, Kong, Redis Cell) |

## Key Formulas

### Sliding Window Counter
For a request at timestamp `t` in window starting at `W`:
- `prevWeight = 1 - (t - W) / windowMs`
- `estimatedCount = prevCount * prevWeight + currCount`

### Token Bucket
- `tokens = min(burst, tokens + (t - lastRefillMs) * (ratePerSec / 1000))`
- Admit if `tokens >= cost`, then `tokens -= cost`.

### GCRA (Generic Cell Rate Algorithm)
- Emission interval: `T = 1000 / ratePerSec`
- Burst offset: `T + τ = T * max(1, burst)`
- `tat = max(storedTat, t)`
- `newTat = tat + T * cost`
- Admit if `t >= newTat - (T + τ)`, then store `newTat`.

### Jain's Fairness Index
For tenant allow ratios `x₁, ..., xₙ`:
- `J(x) = (Σ xᵢ)² / (n · Σ xᵢ²)`, bounded in `[1/n, 1.0]`.
