"""Drive the shipped picker UI using catalog data from the tested artifact."""
from playwright.sync_api import expect


def check_platform_help(page, label):
    """Click the supplied artifact, not a separately served copy of the guide."""
    link=page.get_by_role('contentinfo').get_by_role('link',name='Help',exact=True)
    before=page.url
    link.click(timeout=3000)
    dialog=page.get_by_role('dialog',name=label,exact=True)
    expect(dialog.get_by_role('heading',level=2,name=label,exact=True)).to_be_visible()
    dialog.get_by_role('button',name='Close',exact=True).click()
    expect(dialog).to_be_hidden();expect(link).to_be_focused()
    assert page.url==before


def exercise_header(page, *, android=False, capture=None):
    """Measure the extracted renderer with two synthetic probes; never forward either."""
    import json
    from pathlib import Path
    from urllib.parse import urljoin
    menu=page.get_by_role('combobox',name='Device',exact=True);power=page.locator('#device-power')
    msg=page.locator('header [role=status]');details=page.get_by_role('button',name='Details',exact=True)
    ip,name=('10.77.0.11','Workshop') if android else ('192.0.2.13','Workshop')
    url=lambda route:urljoin(page.url, 'api/'+route)
    saved,probe=url('saved-tittles'),url('probe');held=[];states={}
    device={'ipAddress':ip,'name':name,'customName':False,'source':'device-info','macAddress':'02:00:00:00:00:13'}
    offline={'ipAddress':'192.0.2.14','name':'Shelf'}
    rows=[device]
    storage=page.evaluate('Object.entries(localStorage)')
    unexpected=[]
    def guard(r):
        req=r.request
        if req.url==saved and req.method=='GET':return r.fulfill(json={'ok':True,'tittles':rows})
        if req.url==probe and req.method=='POST' and req.post_data_json=={'ip':ip,'timeoutMs':3000} and len(held)<2:
            held.append(r);return
        if not android and req.url==probe and req.method=='POST' and len(held)==2 and req.post_data_json=={'ip':offline['ipAddress'],'timeoutMs':3000,'includeCurrentMode':True}:
            held.append(r);return
        if req.method=='GET' and req.url in (url('studio/modes'),url('setup/capabilities')):return r.fallback()
        unexpected.append((req.method,req.url));return r.abort()
    def reply_android(index,op,body,result):
        page.wait_for_function('i => window.headerCalls?.length > i',arg=index,timeout=3000)
        calls=page.evaluate('window.headerCalls')
        assert len(calls)==index+1 and calls[index]['op']==op and calls[index]['body']==body,calls
        page.evaluate('([id,r])=>window.androidReply(id,r)',[calls[index]['id'],result])
    def finish(index,result):
        if android:
            # Each reload starts a new bridge. Its inventory read serializes the saved-device probe.
            reply_android(0,'interfaces',{}, {'interfaces':[]})
            reply_android(1,'probe',{'ip':ip,'timeoutMs':3000},result)
        else:
            assert len(held)==index+1;held[index].fulfill(json=result)
    def measure(label):
        box=msg.evaluate("""m=>{const h=m.closest('header'),lane=m.closest('[data-state]'),r=e=>{let b=e.getBoundingClientRect();return [b.x,b.y,b.width,b.height]};return {lane:r(lane),header:r(h),tabs:r(document.querySelector('#control-mode')),width:innerWidth,overflow:document.documentElement.scrollWidth>innerWidth,state:lane.dataset.state,text:m.textContent}}""")
        x,y,w,height=box['lane'];hx,hy,hw,hh=box['header'];assert height==44 and w>=hw*.8 and y>=hy and y+height<=hy+hh+1 and not box['overflow'],box
        assert box['state']==label,box
        if states:
            for k in ('header','tabs','lane'):assert all(abs(a-b)<=1 for a,b in zip(box[k],states['idle'][k])),(label,k,box,states['idle'])
        states[label]=box
        if capture:page.screenshot(path=str(Path(capture)/f"header-{box['width']}-{label}.png"))
    expect(msg).to_have_text('');measure('idle')
    page.route('**/api/**',guard)
    if android:page.evaluate("d=>{sessionStorage.headerFixture='1';localStorage.setItem('tittleSavedDevices',JSON.stringify([d]))}",device)
    before_verify=page.evaluate('Object.entries(localStorage)')
    try:
        page.reload();expect(menu).to_have_value(ip);expect(menu.locator('option:checked')).to_have_text(f'{name} · {ip}')
        expect(menu.locator('option[value=""]')).to_have_count(0)
        expect(msg).to_have_attribute('aria-live','polite');expect(msg).to_have_attribute('aria-atomic','true')
        expect(msg).to_contain_text('Checking '+name);expect(power).to_be_disabled();expect(details).to_be_hidden();measure('checking')
        reason='Offline probe fixture: no reply from '+name+'.'
        finish(0,{'ok':False,'error':reason})
        expect(msg).to_contain_text(name);expect(details).to_be_visible();expect(power).to_be_disabled();expect(menu).to_have_value(ip);measure('error')
        details.click();dlg=page.get_by_role('dialog');expect(dlg).to_contain_text(reason);dlg.get_by_role('button',name='Close',exact=True).click();expect(dlg).to_be_hidden();expect(details).to_be_focused()
        if android:assert page.evaluate('window.headerCalls.length')==2
        page.reload();expect(menu).to_have_value(ip);expect(msg).to_contain_text('Checking '+name)
        finish(1,{'ok':True,'device':device})
        expect(msg).to_have_text(name+' connected.');expect(power).to_be_enabled();expect(details).to_be_hidden();measure('ok')
        expect(msg).to_have_text('',timeout=6500);expect(power).to_be_enabled()
        if not android:
            # A manual switch away from a verified device must retain only the new label.
            rows.append(offline)
            page.evaluate("window.dispatchEvent(new Event('lumatess:setup-saved'))")
            menu.select_option(offline['ipAddress']);expect(msg).to_have_text('Checking Shelf…');expect(power).to_be_disabled()
            finish(2,{'ok':False,'error':'No reply from fixture.'})
            expect(msg).to_have_text('Could not connect to Shelf.')
            expect(menu.locator('option:checked')).to_have_text('Shelf · 192.0.2.14')
            expect(page.locator('#header-brightness')).to_be_enabled()
            expect(page.locator('#lamp-wheel')).to_be_visible();page.locator('#lamp-wheel').press('ArrowRight')  # Local exploration; guard rejects any device write.
            expect(page.locator('#selection-mode')).to_have_text('')
        assert not unexpected,unexpected
        if android:assert page.evaluate('window.headerCalls.length')==2
        assert page.evaluate('Object.entries(localStorage)')==before_verify
        print('RC12_HEADER '+json.dumps({'states':states,'probesIntercepted':2 if android else len(held),'manualOfflineSelection':None if android else offline,'deviceWrites':0}),flush=True)
    finally:
        page.evaluate('rows=>{localStorage.clear();for(const [k,v] of rows)localStorage.setItem(k,v)}',storage)
        page.evaluate("sessionStorage.removeItem('headerFixture')")
        page.unroute('**/api/**',guard);page.reload()


def catalog_selectors(page, *, standalone=False):
    collection = page.locator('select#library-collection')
    category = page.locator('select#factory-category')
    expect(collection).to_be_visible()
    expect(collection.locator('option')).to_have_text(['Factory', 'New · preview only' if standalone else 'New'])
    assert collection.locator('option').evaluate_all('xs=>xs.map(x=>x.value)') == ['factory', 'originals']
    return collection, category


def card_titles(cards):
    labels=cards.evaluate_all('bs=>bs.map(b=>b.getAttribute("aria-label"))')
    assert cards.locator('.preset-caption strong').all_text_contents()==labels
    return labels


def plain_action(page, card):
    expect(card).to_be_visible()
    expect(page.locator('#panel-animation .factory-card[aria-pressed], #panel-animation .factory-card[aria-selected], #panel-animation .preset-check')).to_have_count(0)
    expect(page.locator('#panel-animation dialog, #panel-animation [role="dialog"], #panel-animation .studio-play-button')).to_have_count(0)
    expect(page.locator('dialog[open], [role="dialog"]:visible')).to_have_count(0)


def decoded_art(card, path):
    img = card.locator('.factory-image img')
    expect(img).to_have_attribute('src', path)
    img.evaluate('img=>img.decode()'); assert img.evaluate('img=>img.naturalWidth > 0')


def check_factory(page, rows, *, standalone=False):
    collection, category = catalog_selectors(page, standalone=standalone)
    collection.select_option('factory'); expect(category).to_be_visible()
    cards = page.locator('#factory-tools .factory-card:visible')
    expect(cards).to_have_count(138)
    ordered = page.evaluate("""rows=>{const c=new Intl.Collator('en',{sensitivity:'base'});
      return rows.sort((a,b)=>c.compare(a.name,b.name)||a.id-b.id)}""",rows)
    assert card_titles(cards) == [r['name'] for r in ordered]
    group = ordered[0]['group']; category.select_option(label=group)
    assert card_titles(cards) == [r['name'] for r in ordered if r['group']==group]
    category.select_option(label='All categories'); expect(cards).to_have_count(138)
    assert card_titles(cards) == [r['name'] for r in ordered]
    return ordered


def check_unavailable_presets(page, grid, count):
    # Unavailable presets remain focusable for previews, not activatable for playback.
    buttons = page.locator(grid + ' button')
    expect(buttons).to_have_count(count)
    for button in buttons.all():
        expect(button).to_have_attribute('aria-disabled', 'true')
        expect(button).to_be_disabled()


def check_native_animation(page, rows, originals, capture=None):
    # No verified device: browsing and attempted activation must not send.
    page.emulate_media(reduced_motion='no-preference')
    page.get_by_role('tab', name='Animation', exact=True).click()
    ordered = check_factory(page, rows)
    matrix = next(r for r in ordered if r['id']==5305)
    card = page.get_by_role('button', name=matrix['name'], exact=True)
    card.hover(); decoded_art(card,'factory-pack/'+matrix['motion']+'?v='+matrix['motionSha256'])
    card.click(); plain_action(page,card); page.mouse.move(0,0)
    decoded_art(card,'factory-pack/'+matrix['poster']+'?v='+matrix['posterSha256'])
    credit=page.get_by_text('Factory animations copyright 2016 SPIN-R Ltd.',exact=True)
    expect(credit).to_be_visible()
    if capture: credit.scroll_into_view_if_needed(); page.screenshot(path=capture/'factory-notice.png')
    collection, category = catalog_selectors(page); collection.select_option('originals'); expect(category).to_be_hidden()
    expect(credit).not_to_be_visible()
    cards=page.locator('#originals-library .factory-card:visible'); expect(cards).to_have_count(8)
    originals = sorted(originals, key=lambda row: row['title'].casefold())
    assert card_titles(cards)==[r['title'] for r in originals]
    collection.focus()
    for index,row in enumerate(originals):
        page.keyboard.press('Tab'); card=cards.nth(index); expect(card).to_be_focused()
        decoded_art(card,'originals/'+row['slug']+'/motion.webp')
        card.press('Enter'); plain_action(page,card)
        if index:decoded_art(cards.nth(index-1),'originals/'+originals[index-1]['slug']+'/poster.webp')
    page.keyboard.press('Tab'); decoded_art(card,'originals/'+row['slug']+'/poster.webp')
    if capture: page.screenshot(path=capture/'originals.png')
    return {'factoryCards':len(ordered),'factoryNotice':'Factory animations copyright 2016 SPIN-R Ltd.',
            'originalsDecodedMotion':[r['title'] for r in originals]}
