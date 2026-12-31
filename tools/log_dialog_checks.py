"""Exercise real input on a mounted Logs dialog; do not contact hardware."""
from playwright.sync_api import expect


def check_log_dismissal(page, *, fullscreen=False):
    opener = page.get_by_role('button', name='Logs', exact=True)
    dialog = page.get_by_role('dialog', name='Logs', exact=True)
    # Android fills the WebView: there is no exposed backdrop to tap.
    for action in (('close', 'escape') if fullscreen else ('click', 'tap', 'close', 'escape')):
        opener.click()
        expect(dialog).to_be_visible()
        box = dialog.bounding_box()
        if fullscreen:
            assert box == dict(x=0, y=0, **page.viewport_size), box
            page.touchscreen.tap(1, 1)
        else:
            assert box and box['x'] > 2
            x, y = box['x'] - 2, box['y'] + box['height'] / 2
        dialog.get_by_role('heading', name='Logs').click()
        expect(dialog).to_be_visible()
        if action == 'click':
            page.mouse.move(x + 4, y); page.mouse.down(); page.mouse.move(x, y); page.mouse.up()
            expect(dialog).to_be_visible()
            page.mouse.click(x, y)
        elif action == 'tap':
            page.touchscreen.tap(x, y)
        elif action == 'close':
            dialog.get_by_role('button', name='Close').click()
        else:
            page.keyboard.press('Escape')
        expect(dialog).to_be_hidden(timeout=1500)
        expect(opener).to_be_focused()
        expect(page.locator('dialog[aria-label="Logs"] textarea')).to_have_value('')
