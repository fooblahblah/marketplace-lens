# Installing Marketplace Lens

Marketplace Lens cleans up Facebook Marketplace in your web browser: it hides
listings that are too far away, that ship from elsewhere, or that you've
already said no to, and it can show only the kinds of things you're shopping
for.

**You need:** a Windows PC or a Mac with **Google Chrome**. (Brave and
Microsoft Edge work too; see the end.) It doesn't work on phones or tablets,
or in Safari or Firefox.

It isn't in the Chrome Web Store, so it's installed by hand. It takes about
five minutes. Do the steps in order.

---

## Step 1: Download it

Click this link: **[Download Marketplace Lens](https://github.com/fooblahblah/marketplace-lens/releases/latest/download/marketplace-lens.zip)**

A file called **marketplace-lens.zip** is saved in your **Downloads** folder.

---

## Step 2: Unzip it into your Documents folder

Chrome runs Marketplace Lens from this folder **every time**, so keep it where
you won't delete it by accident. Use Documents, not Downloads.

**On Windows**

1. Open **File Explorer** (the yellow folder icon on the taskbar) and click **Downloads** on the left.
2. **Right-click** `marketplace-lens.zip` and choose **Extract All…**
3. Click **Browse…**, click **Documents** on the left, then click **Select Folder**.
4. Click **Extract**.

**On a Mac**

1. Open **Finder** and click **Downloads** on the left.
2. **Double-click** `marketplace-lens.zip`. A folder called **marketplace-lens** appears next to it.
3. **Drag** that **marketplace-lens** folder onto **Documents** on the left side of the Finder window.

You should now have a folder called **marketplace-lens** in Documents.

---

## Step 3: Turn on Developer mode in Chrome

1. Open Chrome. Click in the **address bar** at the very top (where web addresses go),
   type **chrome://extensions** and press **Enter**.
2. At the **top right** of that page, click the **Developer mode** switch so it turns blue.

![Chrome's extensions page, with the Developer mode switch at the top right outlined in red](docs/install/1-developer-mode.png)

Developer mode only lets Chrome install an extension from a folder.
**Leave it on.** If you turn it off later, Chrome switches Marketplace Lens off.

---

## Step 4: Add the folder to Chrome

1. Click **Load unpacked**. It's at the **top left**, and only appears once Developer mode is on.

   ![The Load unpacked button at the top left, outlined in red](docs/install/2-load-unpacked.png)

2. A window opens for choosing a folder. Click **Documents**, then click **once** on the
   **marketplace-lens** folder, then click **Select Folder** (Windows) or **Select** (Mac).

   **The right folder** has a file called **manifest.json** (or just **manifest**) directly
   inside it. If you open marketplace-lens and see *another* folder called marketplace-lens,
   choose that inner one instead.

3. Marketplace Lens now appears on the page:

   ![Marketplace Lens listed on the extensions page, outlined in red](docs/install/3-installed.png)

**Chrome says "Manifest file is missing or unreadable"?** You chose the wrong folder:
click **Load unpacked** again and pick the folder that has manifest.json in it (see 2. above).

**Chrome warns that it "can't verify where this extension comes from", or reminds you
about developer mode extensions?** That's normal for anything that isn't from the Chrome
Web Store. Keep it.

---

## Step 5 (optional): Pin it to the toolbar

Click the **puzzle-piece** icon at the top right of Chrome, then the **pin** next to
Marketplace Lens. Its magnifying-glass icon then stays next to the address bar,
and clicking it opens the settings.

---

## Step 6: Use it

1. Go to **[facebook.com/marketplace](https://www.facebook.com/marketplace/)** and log in as usual.
2. At the **top right** of the page, just under Facebook's top bar, there's a small
   rounded button with a **magnifying glass**. Click the magnifying glass to open the settings:

   ![The settings panel](docs/install/4-settings.png)

   Changes take effect right away; there's no Save button.

Things to try first:

- **Only listings near you:** under **Location & distance**, tick **Enforce a strict mile
  radius**, type your **ZIP code** under *Center* and click **Set**, then choose how many
  miles under *Within*.
- **Get rid of a listing for good:** each listing has a small **×** in its corner. Click it
  and that listing stays hidden, even after you change your filters.
- **See what's hidden:** the button at the top right says how many listings are hidden
  (for example "24 hidden"). Click that text for the list; **Show** brings one back.
- **Move the button** if it covers something: press on it and drag it anywhere. It stays
  where you put it.
- **Turn it off for a moment:** click the small **switch** at the right end of the button
  to see Facebook as it is (the button then says "Off"). Click it again to turn it back on.
- **Filter by photo:** scroll down to **Image filter**, tick **Hide listings by their photo**
  and click **Test**. The first time, it downloads its picture model (372 MB, once): the
  settings show how far along it is. When it's done they show a green ✓ line.

  ![The Image filter settings: "Hide listings by their photo" ticked, and the Test button](docs/install/5-image-filter.png)

  - To see **only** what you're shopping for, tick **Show only listings matching my
    interests** and write one per line, for example `a photo of a mountain bike`.
    This also reads each listing's title, which needs one more download the first time
    (1.1 GB, once). Under **Judge interests by** you can choose photo and title (best),
    photo only, or title only (fastest).
  - It runs on your computer's graphics chip, and nothing leaves your computer.
  - **It says it "can't use the graphics chip"?** In Chrome, click the **⋮** menu (top
    right) → **Settings** → **System**, turn on **Use graphics acceleration when
    available**, and click **Relaunch**. Then click **Test** again. Some older computers
    can't run it at all; everything else in Marketplace Lens still works.

---

## Getting a newer version

1. Download it again with the link in Step 1.
2. Put the new folder **in the same place**, replacing the old one:
   - **Windows:** delete the old **marketplace-lens** folder in Documents, then do Step 2 again.
   - **Mac:** do Step 2 again; when Finder asks, choose **Replace**.
3. Go to **chrome://extensions** and click the **circular arrow** (↻) on Marketplace Lens.
4. Reload your Marketplace tab.

Your settings are kept, as long as the folder is in the same place as before.

---

## Removing it

Go to **chrome://extensions**, click **Remove** on Marketplace Lens, then delete the
**marketplace-lens** folder from Documents.

---

## Questions

**Is it safe?** It only runs on Facebook Marketplace pages, and it does its work in your own
browser: it doesn't send your Facebook data, your settings or your browsing anywhere. To work
out distances it looks up town names and ZIP codes on two free map services, and the photo
filter downloads its model once. Details: [PRIVACY.md](PRIVACY.md).

**Brave:** the same steps, but the address in Step 3 is **brave://extensions**.

**Microsoft Edge:** the address is **edge://extensions**. The **Developer mode** switch is on
the **left** side of that page, and **Load unpacked** appears near the top once it's on.
