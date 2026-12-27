/* Timing and memory numbers from the glasses, for the diagnostics page on the phone. */
#ifndef MC_STATS_H
#define MC_STATS_H
#include "gm_plugin.h"
#include "mc_bytes.h"
typedef struct { uint32_t count, total_ms, max_ms, since; } mc_stats_t;

static inline void mc_stats_reset(mc_stats_t *s, uint32_t now) { s->count = s->total_ms = s->max_ms = 0; s->since = now; }
/* start: the time before the work, from the same clock. */
static inline void mc_stats_add(mc_stats_t *s, uint32_t start, uint32_t now)
{
    const uint32_t took = now - start;
    ++s->count; s->total_ms += took; if (took > s->max_ms) s->max_ms = took;
}
/* 16 bytes: count, busy ms, longest ms, elapsed ms. */
#define MC_STATS_BYTES 16U
static inline void mc_stats_put(const mc_stats_t *s, uint8_t *to, uint32_t now)
{
    mc_put32(to, s->count); mc_put32(to + 4, s->total_ms); mc_put32(to + 8, s->max_ms); mc_put32(to + 12, now - s->since);
}
/* The largest single piece of memory that can be had now, in steps of 8 KiB. */
static inline uint32_t mc_largest_block(const gm_plugin_host_api_t *host)
{
    for (uint32_t size = 512U * 1024U; size >= 8192U; size -= 8192U) {
        void *block = host->alloc(size);
        if (block != NULL) { host->free(block); return size; }
    }
    return 0;
}
#endif
