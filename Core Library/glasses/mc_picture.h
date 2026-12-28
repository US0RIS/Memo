/* Memory for the video decoder in mc_video.h. The picture is allocated in pieces, because
 * the heap of the glasses is fragmented. */
#ifndef MC_PICTURE_H
#define MC_PICTURE_H
#include "gm_plugin.h"
#include "mc_video.h"
#define MC_BANDS_PER_BLOCK 4U
#define MC_BLOCKS ((GSV_MAX_BANDS + GSV_SPARE + MC_BANDS_PER_BLOCK - 1U) / MC_BANDS_PER_BLOCK)

typedef struct {
    gsv_t video;
    void *block[MC_BLOCKS];
    uint32_t block_size, blocks;
    uint16_t width, height; /* 0 while there is no picture memory */
} mc_picture_t;

static inline void mc_picture_close(const gm_plugin_host_api_t *host, mc_picture_t *p)
{
    for (uint32_t i = 0; i < MC_BLOCKS; ++i) { if (p->block[i] != NULL) host->free(p->block[i]); p->block[i] = NULL; }
    p->block_size = p->blocks = 0; p->width = p->height = 0;
}
/* Prepares for frames of this size and keeps the memory if it still fits. False if the size
 * is not supported or there is no memory. A new size must start with a key frame. */
static inline bool mc_picture_open(const gm_plugin_host_api_t *host, mc_picture_t *p, uint32_t width, uint32_t height)
{
    const uint32_t wide = (width + 15U) & ~15U, bands = (height + 15U) / 16U;
    const uint32_t size = wide * 16U * MC_BANDS_PER_BLOCK, count = (bands + GSV_SPARE + MC_BANDS_PER_BLOCK - 1U) / MC_BANDS_PER_BLOCK;
    if (width == 0U || height == 0U || (width | height) % 8U != 0U || wide > GSV_MAX_WIDTH || bands > GSV_MAX_BANDS) return false;
    if (p->width == width && p->height == height) return true;
    if (size > p->block_size || count > p->blocks) {
        mc_picture_close(host, p);
        for (uint32_t i = 0; i < count; ++i) if ((p->block[i] = host->alloc(size)) == NULL) { mc_picture_close(host, p); return false; }
        p->block_size = size; p->blocks = count;
    }
    p->video.width = (uint16_t)wide; p->video.height = (uint16_t)(bands * 16U);
    for (uint32_t i = 0; i < bands + GSV_SPARE; ++i) {
        uint8_t *band = (uint8_t *)p->block[i / MC_BANDS_PER_BLOCK] + (i % MC_BANDS_PER_BLOCK) * wide * 16U;
        if (i < bands) p->video.band[i] = band; else p->video.spare[i - bands] = band;
    }
    for (uint32_t i = 0; i < GSV_MAX_BANDS; ++i) p->video.changed[i] = 0;
    p->width = (uint16_t)width; p->height = (uint16_t)height;
    return true;
}
/* Decodes a whole frame at once. Simple, but a large one can take longer than one Host call
 * may last: apps with full-size video should call gsv_row a few times per loop instead, and
 * add up the work it returns (Source Shorts Player stops at 3 million instructions per call). */
static inline bool mc_picture_decode(mc_picture_t *p, const uint8_t *data, uint32_t size, bool key)
{
    const gsv_start_t start = p->width != 0U ? gsv_begin(&p->video, data, size, key) : GSV_REFUSED;
    if (start != GSV_STARTED) return start == GSV_SAME;
    while (p->video.row < p->video.height / 16U) if (gsv_row(&p->video) == 0U) return false;
    return true;
}
#endif
