"""Download test photos: Wikimedia Commons thumbnails (500px JPEG), 10 per
kind, into lab/photos/ (gitignored) with manifest.json (each photo's Commons
file name, for attribution). Used by lab/e2e.html and test/engine.test.mjs.

    python3 lab/fetch-photos.py lab/photos
"""
import json, os, sys, time, urllib.parse, urllib.request
OUT = sys.argv[1]
UA = {"User-Agent": "mplens-lab/0.1 (image model test; generic client)"}
CATS = {
    "dirtbike": ["Motocross motorcycles", "Enduro motorcycles", "KTM motorcycles"],
    "mtb": ["Mountain bikes", "Full suspension mountain bikes"],
    "pickup": ["Pickup trucks", "Toyota Tacoma", "Ford F-Series"],
    "helmet": ["Motorcycle helmets", "Bicycle helmets"],
    "sedan": ["Sedans", "Toyota Camry", "Honda Civic"],
    "sofa": ["Sofas", "Couches"],
    "dog": ["Golden Retrievers", "Labrador Retrievers", "Puppies"],
    "house": ["Houses in Colorado", "Ranch-style houses", "Houses in the United States"],
    "swimsuit": ["Bikinis", "Women in swimwear", "Swimsuits"],
    "tools": ["Power tools", "Cordless drills", "Chainsaws"],
}
PER = 10
os.makedirs(OUT, exist_ok=True)
manifest = []
def api(params):
    url = "https://commons.wikimedia.org/w/api.php?" + urllib.parse.urlencode({**params, "format": "json"})
    return json.load(urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=30))
for kind, cats in CATS.items():
    got = 0
    for c in cats:
        if got >= PER: break
        try:
            d = api({"action": "query", "generator": "categorymembers", "gcmtitle": "Category:" + c,
                     "gcmtype": "file", "gcmlimit": 40, "prop": "imageinfo", "iiprop": "url|mime", "iiurlwidth": 500})
        except Exception as e:
            print("  ", c, e); continue
        for p in (d.get("query") or {}).get("pages", {}).values():
            if got >= PER: break
            ii = (p.get("imageinfo") or [{}])[0]
            if ii.get("mime") != "image/jpeg" or "thumburl" not in ii: continue
            name = f"{kind}-{got:02d}.jpg"
            try:
                data = urllib.request.urlopen(urllib.request.Request(ii["thumburl"], headers=UA), timeout=30).read()
            except Exception as e:
                print("  ", e); continue
            open(os.path.join(OUT, name), "wb").write(data)
            manifest.append({"file": name, "kind": kind, "title": p["title"]})
            got += 1
            time.sleep(0.2)
    print(f"{kind}: {got}")
json.dump(manifest, open(os.path.join(OUT, "manifest.json"), "w"), indent=1)
