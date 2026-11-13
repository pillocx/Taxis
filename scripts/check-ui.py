"""Real HTTP/SQLite backend, independent mobile browser sessions; explicit mock GPS."""
from pathlib import Path
import subprocess
from playwright.sync_api import sync_playwright
root=Path(__file__).resolve().parents[1]
server=subprocess.Popen(['node','scripts/ui-server.mjs'],cwd=root,stdout=subprocess.PIPE,text=True)
try:
 base='http://127.0.0.1:'+server.stdout.readline().strip()
 with sync_playwright() as p:
  b=p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox'])
  errors=[]
  def login(role,register=True):
   ctx=b.new_context(viewport={'width':390,'height':844},geolocation={'latitude':20.12,'longitude':-98.74},permissions=['geolocation'])
   page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.goto(base+'/'+('central' if role=='admin' else role))
   if register:
    page.locator('[data-ui=auth-toggle]').click();page.locator('[name=name]').fill(role+' piloto')
    if role=='conductor':page.locator('[name=plate]').fill('HID-123');page.locator('[name=vehicle]').fill('Sedán blanco')
   page.locator('[name=email]').fill(('central' if role=='admin' else role)+'@example.test');page.locator('[name=password]').fill('fixture-password-123');page.locator('#auth button').click();page.wait_for_selector('#tabs button');return page
  d=login('conductor');passenger=login('pasajero');a=login('admin',False)
  a.locator('[data-approve]').click();d.wait_for_function("() => !document.querySelector('[data-action=online]').disabled")
  d.locator('[data-action=online]').click();d.locator('[data-ui=gps]').click();d.wait_for_timeout(1000)
  f=passenger.locator('#request');f.locator('[name=origin]').fill('Plaza Juárez');f.locator('[name=destinationName]').fill('Central')
  for name,value in [('plat','20.12'),('plng','-98.74'),('dlat','20.13'),('dlng','-98.73')]:f.locator('[name='+name+']').fill(value)
  f.locator('button.primary').click();d.wait_for_selector('[data-action=accept]');d.locator('[data-action=accept]').click();d.wait_for_selector('[data-action=arrive]');passenger.wait_for_selector('.pin');pin=passenger.locator('.pin').inner_text()
  d.locator('[data-action=arrive]').click();d.locator('#pin input').fill(pin);d.locator('#pin button').click();d.wait_for_selector('[data-confirm=finish]')
  d.locator('#message input').fill('A bordo');d.locator('#message button').click();passenger.wait_for_selector('.message')
  d.on('dialog',lambda dialog:dialog.accept());d.locator('[data-confirm=finish]').click();passenger.wait_for_selector('#rating');passenger.locator('#rating [name=comment]').fill('Unidad limpia');passenger.locator('#rating button').click();passenger.wait_for_selector('.stars')
  passenger.locator('[data-tab=mapa]').first.click();passenger.wait_for_selector('.map-placeholder')
  assert passenger.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'horizontal overflow'
  assert not errors,errors
  print('PASS: mobile registration, central approval, mock GPS, assignment, PIN, shared chat, finish, rating and unconfigured map fallback. No JS errors.')
  b.close()
finally:
 server.terminate();server.wait(timeout=10)
