/* Fixed Thumb code for the firmware 2.10 animation overlay ABI, not firmware.
 * Init/tick, fixed slots and wait cadence follow ../studio-build/renderer.c.
 * The appended data contains only bounded straight-line integer expressions.
 */
#include <stdint.h>

typedef void (*call0)(void);
typedef void (*call1)(uint32_t);
typedef void (*plot_fn)(int,int,int,uint32_t);
#define WORD(addr) (*(volatile uint32_t *)(uintptr_t)(addr))
#define CTX 0x2000d814u
#define CFG 0x2000dec0u
#define SLOT(offset) WORD(CTX + (offset))
#define PHASE WORD(0x2000d800u)
#define WAIT WORD(0x2000d804u)
#define RAW_UPDATES_PER_STEP 1600u
extern const uint8_t scene_data[], overlay_end[];
static unsigned u16(const uint8_t *p) { return p[0] | ((unsigned)p[1] << 8); }

/* Result is a coordinate 0..7 or -1 on a malformed expression. */
static int evaluate(const uint8_t *p, unsigned size, unsigned t, unsigned i) {
    static const uint8_t rim[8][2] = {{6,3},{6,5},{4,6},{2,6},{1,4},{1,2},{3,1},{5,1}};
    const uint8_t *end = p + size;
    uint16_t stack[16];
    unsigned depth = 0;
    while (p < end) {
        unsigned op = *p++;
        if (op >= 1 && op <= 3) {
            if (depth == 16) return -1;
            unsigned v = op == 2 ? t : i;
            if (op == 1) {
                if (end - p < 2) return -1;
                v = u16(p); p += 2;
            }
            stack[depth++] = (uint16_t)v;
        } else if (op == 8 || op == 9) {
            if (!depth) return -1;
            stack[depth-1] = rim[stack[depth-1] & 7][op-8];
        } else {
            if (depth < 2) return -1;
            unsigned b = stack[--depth], a = stack[depth-1];
            switch (op) {
            case 4: a += b; break;
            case 5: a -= b; break;
            case 6: a *= b; break;
            case 7: a = b ? a / b : 0; break;
            case 10: a = b ? a % b : 0; break;
            default: return -1;
            }
            stack[depth-1] = (uint16_t)a;
        }
    }
    return depth == 1 ? (int)(stack[0] & 7) : -1;
}

/* Stage complete plots locally: a bad final record cannot partially draw. */
static int render(unsigned phase, unsigned len) {
    struct { uint32_t rgb; uint16_t xyz[8]; } plots[8];
    const uint8_t *p = scene_data+4, *end = scene_data+len;
    unsigned count = 0;
    while (p < end) {
        if (count == 8 || end-p < 6) return 0;
        unsigned nx=p[3], ny=p[4], nz=p[5];
        plots[count].rgb = p[0] | ((unsigned)p[1]<<8) | ((unsigned)p[2]<<16);
        p += 6;
        if (!nx || !ny || !nz || nx>64 || ny>64 || nz>64 || nx+ny+nz > (unsigned)(end-p)) return 0;
        for (unsigned i=0; i<8; ++i) {
            int x=evaluate(p,nx,phase,i), y=evaluate(p+nx,ny,phase,i), z=evaluate(p+nx+ny,nz,phase,i);
            if (x<0 || y<0 || z<0) return 0;
            plots[count].xyz[i] = (uint16_t)(x | (y<<3) | (z<<6));
        }
        p += nx+ny+nz;
        ++count;
    }
    ((call1)SLOT(0x684))(0);
    plot_fn plot = (plot_fn)SLOT(0x654);
    for (unsigned k=0; k<count; ++k) for (unsigned i=0; i<8; ++i) {
        unsigned xyz = plots[k].xyz[i];
        plot(xyz & 7,(xyz>>3)&7,xyz>>6,plots[k].rgb);
    }
    return 1;
}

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
    unsigned len=u16(scene_data), loop=u16(scene_data+2), phase=PHASE;
    if (len<4 || len>(uintptr_t)overlay_end-(uintptr_t)scene_data || !loop || loop>1024 || phase>=loop) return 0;
    if (!render(phase,len)) return 0;
    SLOT(4) = *(volatile uint8_t *)(CFG + 0x20u);
    ((call0)SLOT(0x694))();
    PHASE = phase + 1 == loop ? 0 : phase + 1;
    WAIT = RAW_UPDATES_PER_STEP - 1;
    return 1;
}
