/* Firmware 2.10 animation overlay; this is not a firmware image.
 * Fixed adapter from native-midnight-globe-v2. Scene input is only data.
 */
#include <stdint.h>

typedef void (*call0)(void);
typedef void (*call1)(uint32_t);
typedef void (*plot_fn)(int, int, int, uint32_t);
#define WORD(addr) (*(volatile uint32_t *)(uintptr_t)(addr))
#define CTX 0x2000d814u
#define CFG 0x2000dec0u
#define SLOT(offset) WORD(CTX + (offset))
#define PHASE WORD(0x2000d800u)
#define WAIT WORD(0x2000d804u)
#define RAW_UPDATES_PER_STEP 1600u

/* Both symbols are supplied by the linker. Bytes start immediately after .text. */
extern const uint8_t scene_data[];
extern const uint8_t overlay_end[];
static unsigned u16(const uint8_t *p) { return p[0] | ((unsigned)p[1] << 8); }

__attribute__((used,section(".entry"))) int studio_entry(unsigned mode) {
    if (mode > 1) return 0;
    ((call1)0x08004351u)(CFG);
    ((call1)0x08004371u)(CTX);
    if (!mode) {
        ((call0)SLOT(0x690))();
        PHASE = WAIT = 0;
        return 1;
    }
    if (WAIT) { --WAIT; return 1; }
    unsigned len = u16(scene_data), loop = u16(scene_data + 2);
    if (!loop || len < 4 || len > (uintptr_t)overlay_end - (uintptr_t)scene_data) return 0;
    const uint8_t *p = scene_data + 4, *end = scene_data + len;
    unsigned phase = PHASE;
    if (phase >= loop) return 0;
    ((call1)SLOT(0x684))(0); /* Clear once so invisible particles leave no trail. */
    plot_fn plot = (plot_fn)SLOT(0x654);
    while (p != end) {
        if (end - p < 6) return 0;
        unsigned op = p[0], color = p[1] | ((unsigned)p[2] << 8) | ((unsigned)p[3] << 16);
        p += 4;
        unsigned xyz;
        if (op == 1) { xyz = u16(p); p += 2; }
        else if (op == 2 || op == 3) {
            if (end - p < 6) return 0;
            unsigned hold = u16(p), offset = u16(p+2), arg = u16(p+4);
            p += 6;
            if (!hold) return 0;
            unsigned state = (phase + offset) / hold;
            if (op == 2) {
                if (arg & ~0x1c7u) return 0; /* x and z only */
                unsigned age = state % 9;
                if (age == 8) continue;
                xyz = arg | ((7-age) << 3);
            } else {
                if (!arg || (unsigned)(end-p) < 2*arg) return 0;
                xyz = u16(p + 2*(state % arg));
                p += 2*arg;
            }
        } else return 0;
        if (xyz > 511) return 0;
        plot(xyz & 7, (xyz >> 3) & 7, xyz >> 6, color);
    }
    SLOT(4) = *(volatile uint8_t *)(CFG + 0x20u);
    ((call0)SLOT(0x694))();
    PHASE = phase + 1 == loop ? 0 : phase + 1;
    WAIT = RAW_UPDATES_PER_STEP - 1;
    return 1;
}
