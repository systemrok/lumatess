"""Offline source contracts and projection arithmetic only; no Android runtime."""
from pathlib import Path
import re
import unittest


SOURCE = (Path(__file__).resolve().parents[1] / 'src/local/lumatess/preview/WaterfallView.java').read_text(encoding='utf-8')
JAVA = re.sub(r'\s+', '', SOURCE)
DRAW = JAVA.split('voidonDraw(Canvascanvas){', 1)[1].split('}}', 1)[0]


class WaterfallViewTest(unittest.TestCase):
    def test_moving_sequence_draws_only_the_current_sheet(self):
        self.assertNotIn('setAlpha(', DRAW, 'Inactive dim stills must not be drawn')
        self.assertIn('sequence=colors.length==3;', JAVA)
        self.assertIn('intphase=sequence&&running?(int)((tick/PHASE_TICKS)%colors.length):-1;', DRAW)
        self.assertIn('for(inti=0;i<count;i++){Bitmapsheet=sheets[phase>=0?phase:i];', DRAW)
        self.assertEqual(DRAW.count('canvas.drawBitmap('), 2)  # enclosure + lights
        self.assertNotIn('drawText(', JAVA)

    def test_loading_does_not_flash_three_small_tittles_before_motion(self):
        self.assertIn('booleanmotion=ValueAnimator.areAnimatorsEnabled();', DRAW)
        self.assertIn('intcount=sequence&&motion?1:sheets.length;', DRAW)
        # No phase label while the moving sequence is waiting for its last atlas.
        self.assertIn('intphase=sequence&&running?', DRAW)
        self.assertIn('updatePhase(phase);', DRAW)

    def test_centering_and_pair_arrow_clearance(self):
        self.assertIn('if(gap>0)drawArrow(canvas,gap);', DRAW)
        self.assertIn('floatgap=count==2?Math.min(32f*getResources().getDisplayMetrics().density,getWidth()*.16f):0;', DRAW)
        self.assertIn('floatslot=(getWidth()-gap)/count;', DRAW)
        self.assertIn('floatw=Math.min(slot*.96f,getHeight()*W/(float)H),h=w*H/W;', DRAW)
        self.assertIn('floaty=(getHeight()-h)/2;', DRAW)
        self.assertIn('floatx=(i+.5f)*slot+i*gap-w/2;dest.set(x,y,x+w,y+h);', DRAW)
        self.assertIn('floatx=getWidth()/2f,y=getHeight()/2f,r=gap*.3f;', JAVA)
        self.assertIn('arrow.setStrokeWidth(gap/16);', JAVA)
        self.assertIn('canvas.drawLine(x-r,y,x+r,y,arrow);', JAVA)
        self.assertIn('W=252,H=222;', JAVA)
        for width in (128, 216, 287, 344, 600, 960):
            for count, height in ((1, 174), (1, 180), (2, 132), (3, 180)):
                gap = min(32, width * .16) if count == 2 else 0
                slot = (width - gap) / count
                w = min(slot * .96, height * 252 / 222)
                h = w * 222 / 252
                left = [(i + .5) * slot + i * gap - w / 2 for i in range(count)]
                self.assertAlmostEqual(left[0], width - (left[-1] + w))
                self.assertGreater(left[0], 0)
                self.assertLessEqual(h, height + 1e-6)
                for a, b in zip(left, left[1:]):
                    self.assertLess(a + w, b)
                if count == 2:
                    extent = gap * .3 + gap / 32  # include rounded stroke caps
                    self.assertLess(left[0] + w, width / 2 - extent)
                    self.assertGreater(left[1], width / 2 + extent)
                if count == 1 and width >= 216:
                    self.assertAlmostEqual(h, height)

    def test_lit_start_and_two_complete_cycles_per_color(self):
        # Bind the arithmetic to the Java constants and clock, not a runtime fixture.
        timing = re.search(r'TICK_MS=(\d+),POSTER=(\d+),FRAMES=(\d+),PHASE_TICKS=(\d+)\*FRAMES;', JAVA)
        if timing is None:
            raise AssertionError('Missing lit start and frame cadence')
        step, poster, frames, repeats = map(int, timing.groups())
        self.assertEqual((step, poster, frames, repeats), (11, 42, 100, 2))
        self.assertIn('longtick=running?(SystemClock.uptimeMillis()-started)/TICK_MS:0;', DRAW)
        self.assertIn('intframe=(int)((tick+POSTER)%FRAMES);', DRAW)
        self.assertIn('x0=frame%10*cw,y0=frame/10*ch;', DRAW)
        for elapsed in range(6601):
            tick = elapsed // step
            phase = tick // (repeats * frames) % 3
            frame = (tick + poster) % frames
            self.assertEqual(phase, elapsed // 2200 % 3)
            self.assertEqual(frame, (42 + elapsed % 1100 // 11) % 100)
            self.assertTrue(0 <= frame // 10 < 10 and 0 <= frame % 10 < 10)

    def test_posters_loading_and_decoder_budget(self):
        self.assertIn('booleanrunning=motion&&isShown()&&'
                      'getWindowVisibility()==VISIBLE&&sheets[sheets.length-1]!=null;', DRAW)
        self.assertIn('if(running)postInvalidateOnAnimation();', DRAW)
        self.assertIn('options.inSampleSize=colors.length==1?1:2;options.inScaled=false;', JAVA)
        self.assertIn('sheet.getWidth()!=10*W/options.inSampleSize||sheet.getHeight()!=10*H/options.inSampleSize', JAVA)
        self.assertIn('for(inti=0;i<colors.length;i++){if(ticket!=generation)return;', JAVA)
        self.assertIn('post(()->{if(ticket!=generation)return;sheets[index]=sheet;', JAVA)
        self.assertIn('java.util.Arrays.fill(sheets,null);', JAVA)
        self.assertNotIn('Bitmap.create', DRAW)
        self.assertNotRegex(SOURCE, r'Activity|Provision|startService|java\.net\.|android\.net\.')

    def test_phase_delivery_is_posted_coalesced_and_cancelled(self):
        self.assertRegex(SOURCE, r'(?m)^    void setPhaseListener\(IntConsumer listener\)')
        self.assertIn('importjava.util.function.IntConsumer;', JAVA)
        self.assertIn('updatePhase(phase);', DRAW)
        self.assertNotIn('.accept(', DRAW)
        self.assertIn('if(currentPhase==next)return;currentPhase=next;postPhase();', JAVA)
        self.assertIn('removeCallbacks(notifyPhase);if(isAttachedToWindow()&&phaseListener!=null)post(notifyPhase);', JAVA)
        self.assertIn('notifyPhase=()->{if(!isAttachedToWindow()||phaseListener==null||deliveredPhase==currentPhase)return;'
                      'deliveredPhase=currentPhase;phaseListener.accept(currentPhase);', JAVA)
        self.assertEqual(JAVA.count('.accept('), 1)
        self.assertIn('phaseListener=listener;deliveredPhase=UNSET;postPhase();', JAVA)
        self.assertIn('super.onAttachedToWindow();intticket=++generation;postPhase();', JAVA)
        self.assertIn('super.onVisibilityAggregated(visible);if(visible)invalidate();elseupdatePhase(-1);', JAVA)
        self.assertIn('onDetachedFromWindow(){generation++;removeCallbacks(notifyPhase);'
                      'currentPhase=-1;deliveredPhase=UNSET;', JAVA)


if __name__ == '__main__':
    unittest.main()