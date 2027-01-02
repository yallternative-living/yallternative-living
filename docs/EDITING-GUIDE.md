# Editing Y'allternative Living — the long reference

> **Looking for how to do something?** Press **Help** at the bottom left of `/admin`. That page (`admin/help.html`) is the short, everyday guide. This one is the detail behind it, for the odd question it doesn't answer.

Hey Savanna! Welcome to your shop's management guide. You do **not** need to be a coder or web developer to run Y'allternative Living. This guide is written specifically for you to manage products, adjust prices, run multi-buy volume deals, launch sales, update market schedules, and share stories easily.

Nothing in this dashboard touches customer credit card numbers or sensitive payment info — Stripe securely handles checkout and transactions behind the scenes (see `docs/DEVELOPMENT.md` section 8, or `docs/SETUP-GUIDE.md` for account connections).

---

## 1. Your Dashboard Overview: The Editor at `/admin`

Whenever you want to make changes to the live site, open **yallternativeliving.com/admin** in any web browser and log in (see [How to Log In](#2-how-to-log-in) below).

Your dashboard is organized into clean, partitioned sections in the left sidebar:

### Content & Catalog (Collections)
- **Products (Top Priority)**: Manage your catalog items, edit prices, set size/scent variants, upload photos, add ingredients, and update stock levels. Features a **Filter** menu (*In Stock*, *Out of Stock*, *Coming Soon*, *Salves & Balms*, *Bath Soaks*), collapsible category accordion groups, fast search, and live preview links.
- **Journal** *(off by default — hidden from the sidebar until you turn on `Site Settings` → `Switches & branding` → `Site · Show the Journal (blog)`, save, and reload)*: Each post is its own entry with a **New** button. Write kitchen updates, herbal deep-dives, and community announcements with a visual formatting toolbar and live preview links.

### Store Operations (Sections)
1. **Shop & Catalog Settings** — Your store mechanics:
   - **Shop details & shipping** (first thing in the form): Etsy sync counters, free shipping threshold, **Free gift** threshold and name, **Gift wrapping** add-on settings, cart reward tiers, and Build-Your-Own Box settings.
   - **Multi-buy deals**: Set up mix-and-match multi-buy category tiers (like *Any 2+ 2 oz Salves for $15 each*).
   - **Category sales**: Put whole categories on sale at once with percentage discounts (e.g. *15% off Body & Skin*).
   - **Gift bundles**: Create curated gift sets (*Discovery Flight*, *Everyday Armor Kit*) at a price you set.
   - **FAQ**: Update questions and answers on shipping, returns, paying, gift cards, promo codes, ingredients, shelf life, and custom orders.
2. **Markets & Pop-Ups** — Add upcoming pop-up markets, craft fairs, and Pride events. Upcoming dates display chronologically, and past appearances automatically archive themselves under "Recent Appearances."
3. **Customer Reviews** — Publish customer reviews and choose which glowing testimonials feature on the homepage carousel.

### Global Configuration (Sections)
4. **Site Settings** — Update homepage hero copy, About page story, bio photos, logos, social share images, and toggle site features on or off.
5. **Quiz** — The questions, answer options, and product recommendations behind the Apothecary Recommendation Quiz.
6. **Wholesale & Stockists** — Update opening order minimums, reorder minimums, wholesale margins, small-batch lead times, tester policy, shipping terms, and featured wholesale-ready products on `wholesale.html`.
7. **Social Feed Backup** *(under **Administration → Site Settings**; on mobile open **Menu → Administration → Site Settings**)* — Backup Instagram posts shown in the homepage photo strip if the live Behold feed from `@yallternativeliving` is off, blank, or temporarily unreachable.

> **💡 The "Hit Save and Done" Rule:** Whenever you edit products, prices, or settings in `/admin`, simply click **Save**. You never have to worry about git branches or pull requests. Consecutive edits wait 1 minute to batch together and go live in about 3–5 minutes total — or tap **Publish Now** in the bottom-right corner (it shows a badge with your pending edits) to skip the 1-minute wait and go live in about 2–4 minutes. Only quick restocks in **Orders & Fulfillment → Live Inventory** update immediately.

---

## 2. How to Log In

Go to `yallternativeliving.com/admin` and press **Sign In with GitHub** (or **Sign In Using Access Token** if you're using an access token). The browser remembers you after that.

---

## 3. Step-by-Step Walkthroughs

---

### A note on Spanish

Your shop reads in English and Spanish. (Until October 2026 it also offered
German, French, Japanese, Chinese, Vietnamese, Korean and Portuguese; those
were removed so the Spanish could be kept properly up to date.)

Spanish is translated by hand now, not by an automatic helper. When you save a
change to a product name, blurb, description or any other wording in `/admin`,
that piece of wording shows in English to a customer reading in Spanish until
someone translates it — nothing looks broken and nothing needs fixing on your
side. Tell Steven when you have changed wording you want in Spanish, and it
gets translated in one batch. Product names always stay as they are.

---

### A note on wording, and the check that reads it

Two checks watch for wording that reads like a health promise ("brings the itch
right down", "helps with eczema") or a bug-repellent promise ("keeps the
mosquitoes off"):

- **Live pre-save claims warning banner in `/admin`:** While you type in any
  open field across the editor, a live warning banner
  appears in the bottom-right overlay dock above the publish bar before you
  save if a phrase matches a health or pesticide claim (collapsed sections are
  checked as soon as you open them; see `Help` inside `/admin` for a quick
  summary). For most flagged phrases, it never changes your words and still
  lets you save — the exceptions are the word `"prescription"` (or
  `"prescriptions"`) in regular copy fields and restricted medical, pest, or
  substantiation terms in **Extra search words**, both of which switch the
  banner to red and hard-block saving in `/admin` until you rephrase them (for
  example, replacing `"prescription"` with "match", "recommendation", or
  "routine").
- **Post-save email review:** After you save, a second check reads only the
  wording you just changed — not the whole shop, and never anything you left
  alone. If anything slipped through, you get an email with your own sentence
  quoted, one plain line about why that particular wording is the kind the FDA
  or the EPA cares about, and one or two ways to say the same thing that sound
  like you. That is all it does. **It never changes your words**, it cannot stop
  your edit going live, and there is nothing to approve or dismiss — if the note
  is not useful, ignore it.

Two things it will not pester you about. The four wordings from the September
review that are still your decision — "Y'all Heal Now", "Sleep Salve",
"Backroad Recovery" and the bug spray — are listed at the bottom of the note as
things you already know about, never as something new. And a save with nothing
worth flagging sends you nothing at all, so an email from it means there is
genuinely something to look at.

---

### A note on search words

You do not have to guess what a customer will type. Fill in **Search keywords**
on a product with whatever comes to mind and leave the rest alone — after you
save, the site adds more search words for you, on its own, within a few minutes.
It adds the plain-language ones people actually use ("that bug stuff"), the
occasions ("stocking stuffer", "post hike"), the ingredient names, and the
common misspellings.

**Your own keywords always win.** They come first, nothing you wrote is ever
changed or removed, and if the site had already added a word you later type
yourself, yours is the one that stays. None of the added words are written into
your product — they exist only so the search box can find the right thing.

Symptoms, named conditions, medical/treatment words, pest/repellency words, and
substantiation claims (like "natural", "organic", "clean", or "baby safe") must
stay out of **both** product **Search keywords** and **Site Settings → Search
settings → Extra search words** — entering a medical, condition, pest, or
substantiation term in **Extra search words** blocks saving in `/admin` until
the banned term is removed. Use **Extra search words** only for
everyday lay sensory phrases (like `"dry skin"`, `"itchy skin"`, `"sore feet"`,
or `"porch nights"`). The site follows the same rule when it adds words for you,
and Steven gets a list of anything it decided not to add.

### When somebody searches a medical word

Some customers will type a condition or a medicine word into the search box —
"psoriasis", "cure", "pain", "wound salve" — and some will type a bug word,
"mosquito bites" or "ticks". You do not have to write anything for that, and you
should not try to. The site already recognises those words. It shows a short
note above the results that says Y'allternative Living makes comfort products, not medicines, and
that nothing here is meant to diagnose, treat, cure or prevent anything, and it
points the customer at the right shelf — dry, rough skin, or wind-down, or after
a long day, or porch nights and trail days — by name, not by condition and not
by bug. Their ordinary words still work while it does: "wound salve" still
brings back the salves and "bug spray" still brings back the bug spray, because
only the medical or bug word is set aside.

The bug words are on that list for a different law than the rest, which is why
they are there even though nobody would call a mosquito a disease: naming the
pest is what turns a spray into a regulated pesticide, so the site treats
"mosquito", "tick" and "bites" the same way it treats "eczema". That is also
why the bug spray's own description is on Steven's list to look at.

**That list of words is not something to add to.** It is not a menu, it is not
in your dashboard, and it must never turn into a row of buttons or a "popular
searches" list with conditions on it. Recognising the word somebody typed is
fine; offering a list of conditions to click is the thing that would get the
shop in trouble. If you think a word is missing, tell Steven rather than putting
it anywhere yourself.

---

### Walkthrough 1: Products, Pricing, Variants & Stock Levels

#### A. Changing a Product's Base Price
1. In `/admin`, click **Products** under **Collections** in the left sidebar.
2. Click the item you want to edit (e.g., *Y'all Heal Now Miracle Frankincense Salve*). You can filter the catalog using the **Filter** menu (*In Stock*, *Out of Stock*, *Coming Soon*, *Salves & Balms*, *Bath Soaks*) or use the search bar.
3. Find the **Price** field and type the new price (e.g. `20`).
4. Click **Save** in the top bar. All bundle discounts, cart calculations, and SEO tags update automatically!

#### B. Adding Sizes, Scents, or Style Variants (using Price difference)
For products available in different sizes (e.g. 1 oz vs 2 oz salve, 4 oz vs 8 oz soak) or scent blends:
1. Open the product and expand the **Variants (Sizes / Scents)** section.
2. Set **Variant type** to `Size`, `Scent`, `Blend`, or `Option`.
3. Under **Options**:
   - **Base Option (Required Rule)**: Exactly **one** option must have a **Price difference** of `0`. This represents your base price entered above (e.g., Option name `2 oz`, Price difference `0`).
   - **Additional Options (+ / - Deltas)**: Enter how much more or less the other sizes cost compared to the base price:
     - For a smaller size that costs less (e.g. 1 oz Salve for $14 when base is $20): enter `-6`.
     - For a larger size that costs more (e.g. 8 oz Soak for $24.00 when 4 oz base is $14.00): enter `10.00`.
   - **⚠️ Character Trap**: Never use the characters `[`, `]`, or `|` inside option names (e.g. write `2 oz Glass Jar`, **not** `2 oz [Jar]`), as those symbols are used internally by the shopping cart.

#### C. The 6 Inventory & Availability States
Manage stock with complete transparency and urgency without artificial hype.

**The count runs itself.** **Stock count** is where you *set* a number; the shop then counts it down on its own as orders are paid (and puts units back when a checkout is abandoned or an order is fully refunded). A product you set to `10` that sells 3 shows "Only 7 left" — and, at 0, "Sold Out" — with no edit from you and no publish. Two things follow from that:

- **Saving a new Stock count resets the live count to that number.** Only retype it when you have actually recounted the shelf; re-saving the product with the *same* number leaves the live count alone.
- **Site Settings → Switches & branding → Shop · Show live stock counts** (on by default) is the switch for the shop showing the live number. Off, product cards show the count as it was at the last publish; checkout still uses the live one so it can never sell what has already gone.

**Restocking? Use Orders & Fulfillment → Live Inventory.** It shows what is really left right now, has **+5** and **+10** buttons, and takes effect at once with nothing to publish. You can narrow the list with the **Live Inventory** filter chips (**Low Stock (≤5)**, **Sold Out**, **Waitlist**), toggle **Low Stock First** to sort lowest stock and highest waitlist to the top, and click **Print Market Prep** to print a low-stock-first checklist for packing market bins and restocking batches. The "Stock count" field on a product shows the number you last typed, not what is left: if you typed 5 in spring and sold all 5, typing 5 again changes nothing, because to the site nothing changed. The one exception: if the product's Stock count says **0**, type the new number there and save, so the product page is rebuilt for sale as well.

**Sizes that run out separately.** A tee with 1 L and 3 1X on the shelf should not say "Only 4 left" on L. Open **Variants → Options** and give **every** option its own **Stock count for this option**. Once every option has a number, each size counts down on its own, the product page shows the count for the size being looked at, a size that reaches 0 greys out by itself, and the product-level Stock count is ignored. It is all or none: fill in every option, or leave them all blank to keep one shared count. If only some options are filled in, the editor blocks **Save** inline and highlights the options field until every option has a count or all of them are blank.

**Your Square register counts the same number.** Once Square is connected (SETUP-GUIDE Step 10), every sale rung up at a market — cash, card, tap, or a freebie rung as a 100% discount — comes off the Stock count within seconds, and the live count is sent back to Square so the register shows what's left. The match is the item's **SKU in Square**: set it to the product's ID (`lavender-soak`), or the ID plus a size (`lavender-soak/24-oz` — which shares one shelf count by default, or counts down that size's own stock when every option has its own **Stock count for this option** above), or list your existing SKUs under the product's **Square SKUs (register)** field here. If a register sale can't be matched you get an email naming the item; fix its SKU, then adjust the Stock count for the ones already sold. **Site Settings → Switches & branding → Shop · Sync stock with Square** pauses it. Correct counts here, never in Square — the site is the boss of the number and overwrites Square's within the hour.


| Desired Storefront Experience | What Customers See | How to Configure in `/admin` |
|---|---|---|
| **1. Made-to-Order / Unlimited** | Standard active "Add to Cart" button | Leave **Stock count** blank (empty) and ensure **In stock** is checked. |
| **2. Low-Stock Urgency Badge** | "Only 3 left! — order soon" warning badge on card | Enter a number from `1` to `5` in **Stock count** — or set any number and let sales bring it down to 5. |
| **3. Entire Product Sold Out** | "Sold Out" badge; buy button replaced with "Email Me When Restocked" signup | Enter `0` in **Stock count** OR uncheck **In stock** — or let the last unit sell; the live count reaching 0 does the same. |
| **4. Single Variant Sold Out** | Size dropdown displays option greyed out (e.g. "1 oz — sold out"; unclickable) | Expand **Variants → Options**, find that option, and switch **Sold out?** to `ON` — or, if the options have their own Stock counts, let that size's count reach `0`. *Never delete the option, so customers know you make it and it will return!* |
| **5. Coming Soon / Launch Signup** | "Coming Soon" badge; buy button replaced with "Email Me When It Launches" signup | Switch **Coming soon** to `ON` (checked). |
| **6. Work in Progress / Paused Seasonal Item (Draft)** | Hidden completely from the shop, search, sitemap, and feeds; any gift set containing it pauses automatically and comes back when you turn draft off | Switch **Save as draft** to `ON` (checked). Filter by **Drafts** in Products to find and finish or re-publish it anytime. *(Not available for the gift card — uncheck **In stock** to pause gift card sales.)* |

**Deleting a product for good.** In **Products**, tick it in the list and press **Delete**. The site tidies up after it: its page goes (old links and QR codes land on the shop), it leaves every other product's "Pairs well with" and the quiz, and its reviews stay up as reviews of the shop. **Any gift set that contained it comes off the shop too**, because the set's name, price and description were written for what was in it. To bring the set back, open **Shop & Catalog Settings → Gift bundles**, swap the missing product for another and check the price. If you might make the product again, mark it sold out or switch **Save as draft** on instead. The one product you can't delete is the gift card, because cards already sold depend on it; untick **In stock** to stop selling it.

---

### Walkthrough 2: Multi-Buy Volume Deals

Multi-buy deals encourage customers to mix and match multiple items within a category to unlock volume savings (e.g., *Buy 2 or more 2 oz Salves for $15 each*, regularly $20 each).

#### How Multi-Buy Works in the Cart:
- If a customer adds 1x *Frankincense Salve (2 oz)* ($20), it rings up at $20.
- As soon as they add 1x *Sleep Salve (2 oz)* ($20), the cart detects 2 qualifying items in `salves`, drops BOTH to $15 each, and totals $30 with a cheerful savings announcement!
- If they add a 3rd qualifying salve, it also receives the $15 rate ($45 total).

#### How to Create or Adjust a Volume Deal:
1. In `/admin`, open **Shop & Catalog Settings** in the left sidebar.
2. Click to expand **Multi-buy deals**.
3. Click an existing rule (e.g., `2 oz Salve Multi-Buy`) or click **Add Deal**:
   - **Deal ID**: Read-only and auto-generated from the deal name when you save a new deal — leave it blank on a new deal and never change it once the deal is live.
   - **Deal name**: A descriptive title for your reference (e.g. `2 oz Salve Multi-Buy`).
   - **Category**: Select the category from the dropdown (e.g. `Salves & Balms`).
   - **Qualifying variant** *(optional)*:
     - Type a specific variant label (e.g. `2 oz`) if the deal only applies to that specific size. (1 oz jars or balms in other sizes remain unaffected).
     - Leave blank if *all* products and sizes in that category qualify.
   - **Minimum quantity**: The quantity threshold needed to activate the discount (e.g. `2`).
   - **Discounted unit price**: The discounted unit price (e.g. `15`).
   - **Deal badge wording**: The badge copy shown on product cards and cart summaries (e.g. `2+ for $15 each`).
   - **Deal enabled**: Toggle `ON` to run the deal, or toggle `OFF` to pause the promotion anytime without deleting your setup.
4. Click **Save**.

---

### Walkthrough 3: Category Sales & Single-Item Sales

#### A. Running a Storewide Category Sale
Put an entire category on sale at once (e.g. 15% off all *Body & Skin*):
1. In `/admin` → **Shop & Catalog Settings**, open **Category sales**.
2. Click **Add Sale**.
3. **Which category is on sale**: Pick the category from the dropdown (e.g. `Body & Skin`).
4. **Percent off**: Type the percentage discount (e.g. `15` for 15% off).
5. **Sale name customers see**: Enter the badge headline (e.g. `Spring Body Care Sale`).
6. Click **Save**. Every item in that category automatically shows a sale badge, calculated discount price, and crossed-out regular price.

#### B. Single-Product Sale
Put just one item on flash sale:
1. In **Products**, open the item.
2. Expand the **Sale** box.
3. Enter the **Sale price** (e.g. `15.00`) and the **Sale name customers see** (e.g. `Flash Sale`).
4. Leave **Original price (optional)** blank: the crossed-out price fills itself in.
5. Click **Save**.

---

### Walkthrough 4: Curated Gift Sets & Bundles

Bundles are pre-curated collections (like the *Grit & Grace Starter Set* or *Discovery Flight*).

- **You type the set's price.** The crossed-out "was" price is added up from the products inside. If you change a product's price, check the sets it's in. **Discount percent (backup)** is only used when the set price is empty.
- **How to Create or Edit a Bundle**:
  1. In `/admin` → **Shop & Catalog Settings**, open **Gift bundles**.
  2. Click **Add Bundle** or click an existing bundle to edit.
  3. **Bundle name**: Give your gift set a warm name (e.g. `Backwoods Burnout Recovery Kit`).
  4. **Products in this bundle**: Select 2 or more products by typing and clicking their real product names from the searchable dropdown list.
  5. **Set price**: What the whole set costs, a few dollars under its products' own prices added up.
  6. **Bundle description**: Write a vivid description of who it's for and what's inside.
  7. Click **Save**.

---

### Walkthrough 5: Shop Settings, Technical Filters & Navigation

At the top of **Shop & Catalog Settings**:

| Setting | Where to Find It | What It Controls |
|---|---|---|
| **Free shipping threshold** | `Shop details & shipping` | Set the dollar amount where shipping becomes free (default is `$40`). Set to `0` to disable free shipping. |
| **Free gift** | `Shop details & shipping` | Set **Free gift threshold** (default `$60`; set to `0` to pause the promotion while keeping your saved gift choices), **Free gift name** (e.g. `Free Handcrafted Pocket Salve`), and **Free gift options** (pick, reorder, or remove the products eligible shoppers can choose from—or opt out of—in the cart drawer, with their chosen salve printed on the order and packing slip). Any out-of-stock or coming-soon product is hidden from shoppers automatically and flagged in the live **Cart Drawer Free Gift Preview** card so you can verify formulas, allergens, and ingredients before publishing. |
| **Gift wrapping** | `Shop details & shipping` | Toggle **Enable gift wrapping** to show or hide the paid gift-wrap add-on in the cart drawer and Stripe Checkout. **Gift wrap label** (blank falls back to `"Add gift wrapping"` with a non-blocking warning), **Gift wrap description**, and **Gift wrap price** (`$0.01`–`$100.00`) stay editable at any time, even when **Enable gift wrapping** is off. Saving with a `$0`, negative, or blank price while enabled is blocked because non-positive prices hide gift wrapping at runtime; toggle **Enable gift wrapping** off to pause it without erasing your saved copy or price. Check the live **Cart Drawer Gift Wrap Preview** card in the preview pane before publishing. When a buyer marks an order as a gift, they also get a shareable price-free gift receipt link that shows the items and gift note while hiding prices, totals, and buyer details. |
| **Etsy Live Counters** | `Shop details & shipping` | Update your live Etsy star rating (e.g. `4.9`), review count (e.g. `32`), and total sales (e.g. `105`) to keep your site trust badges synced. |
| **Build-Your-Own Box** | `Shop details & shipping` | Set minimum items (e.g. `3`), maximum items (e.g. `5`), discount percent (e.g. `10%`), and select eligible categories for custom boxes. |
| **Product categories** | `Product categories` | Add or rename category buttons across the top of `/shop.html`. |
| **Shop FAQ** | `FAQ` | Add or edit question & answer pairs shown on the FAQ page (the shop page links to it). To link to another page inside an answer, highlight the words and click the link button in the toolbar (e.g. `events.html` or `orders.html`). New or changed answers show in English on the Spanish site until they are translated. |

#### The phone filter bar

On a phone the shop no longer shows every category and vibe button above
the products. Customers get one row -- the search box, a **Filter** button
(with a little count of how many filters are on) and a **Sort** button -- and
tapping either slides up a panel holding the same category, vibe, scent
and sort choices. Filters they pick show as small removable chips above the
products, with a **Clear all** next to them. Tablets and computers still show
the full row of buttons exactly as before.

The categories, vibes and scents in that panel are the ones you already
manage (**Product categories**, **Product vibes**, each product's **Scent**);
nothing about editing them changes. The words on the row and the panel are
yours too: **Site Settings → Shop page → Phone filter bar wording**.

| Field | What it is | Standard wording |
|---|---|---|
| **Filter button** | Opens the panel. The count of active filters is added for you. | `Filter` |
| **Sort button** | Opens the panel at the sort choices. | `Sort` |
| **Panel heading** | The title at the top of the slide-up panel. | `Filter & sort` |
| **Category group heading** | Sits above the category buttons inside the panel. | `Category` |
| **Vibe filter label** | What to call the secondary filter row across the shop (updates the mobile filter panel heading). | `Vibe` |
| **Price filter label** | Heading for the price-range filter pills inside the filter panel. | `Price` |
| **Formula & sensitivities label** | Heading for the Vegan, Essential Oil Free, Unscented, and Sensitive Safe filter row. | `Formula & Sensitivities` |
| **Allergen exclusions label** | Heading for the Avoid Ingredients allergen filter row. | `Avoid Ingredients` |
| **In-Stock Only toggle** | Label for the button that hides Coming Soon and Sold Out items. | `In-Stock Only` |
| **Apply button** | Closes the panel and shows the results. | `Apply` |
| **Clear-all button** | Resets every filter and the search box. Shown in the panel and next to the chips. | `Clear all` |
| **Active filters label** / **Remove-chip word** | Read aloud by screen readers only (the chip row's name, and the word before a chip's name, e.g. "Remove Salves & Balms"). Never shown on screen. | `Active filters` / `Remove` |

Leave any field blank to keep the standard wording. Like the rest of the
site's copy, new wording shows in English until it is translated (see "A note
on Spanish" above).

---

### Walkthrough 5a: Promo codes (discount codes)

Promo codes are **not** created in the dashboard -- they live in Stripe, which
is what actually takes the money off. To jump straight there from `/admin`, open
**Orders & Fulfillment** and select **Stripe Coupons** in the header bar (on
narrow or short screens, open **Orders & Fulfillment → More → Stripe Coupons**). The
click-by-click for making one is in `docs/SETUP-GUIDE.md`, Step 3, part E. What
the dashboard controls is how the shop *presents* them:

| Setting | Where to Find It | What It Controls |
|---|---|---|
| **Accept promo codes in the cart** | `Site Settings` → `Switches & branding` → `Shop · Accept promo codes in the cart` | ON (the default) adds an "Add promo code" box to the cart, beside the gift card one. The shop checks the code with Stripe the moment it is typed and shows the discount and the new total *before* checkout, so nobody finds out on the payment page. OFF hides the box and disables promo codes at checkout (Stripe's hosted promo field is never enabled). Promo codes stack with up to 5 gift cards at checkout, though they never apply to a gift card purchase or shipping. |
| **Promo code prompt** | same screen -> `Shop · Promo code prompt` | The words on that box ("Add promo code"). Keep it short -- it shares a row with the gift card prompt. |

Things worth knowing:

- A code is checked twice: once in the cart (so the total is right) and again
  at checkout (so the total Stripe charges is the one the cart showed). A code
  that stops working in between -- expired, used up, or the cart dropped under
  its minimum -- is taken off with a plain sentence, never silently charged at
  full price.
- The cart re-checks a code on its own when the cart changes, so a
  "$50 minimum" code that was applied at $60 comes off (and says why) if the
  customer removes something.
- What customers see when a code does not work is written in the site, not by
  Stripe: "That code isn't valid", "This code needs a subtotal of at least
  $50", "That code has expired or has already been used". No Stripe wording,
  and never the code's internal ids.
- Coupons in Stripe that are limited to specific Stripe *products* do not work
  here (the shop builds its prices at checkout time rather than from Stripe's
  product catalog) -- make coupons that apply to the whole order.
- Free shipping is not something a code can grant: Stripe discounts the goods,
  never the postage. Use the free-shipping threshold for that.

### Walkthrough 5b: Marking an order shipped

Use **Orders & Fulfillment** — the button at the bottom left of `/admin` (hidden while you are signed out; it appears once you sign in) — to send your customer their tracking number without logging into Stripe:

1. Open **Orders & Fulfillment** and look under **To Ship**.
2. To include a slip in the box, click **Print Packing Slip** on the order card (also available under **All Orders**). The printed sheet lists the customer's items, any free salve they selected, any gift wrapping or gift note, and shipping or market-pickup details. If a buyer marked the order as a gift, they also receive a price-free gift receipt link to share with the recipient (no prices, totals, or buyer details shown).
3. Paste the carrier's tracking link (`http://` or `https://` — anything else is refused with a message rather than saved).
4. Click **Mark Shipped** to push the update to Stripe automatically.

Need a spreadsheet of orders for bookkeeping or market records? Switch to the **All Orders** tab in **Orders & Fulfillment** and click **Export CSV**.

#### Handling Order Holds and Change Requests

When a shopper submits a pre-fulfillment cancellation, address change, workshop seat transfer, pickup reschedule, or switch-to-shipping request before an order ships, a hold banner appears directly on that order card in **Orders & Fulfillment** and locks the shipping form so a label cannot be printed by mistake:

- Standard parcel holds show a **HOLD SHIPMENT** banner; workshop attendee transfers show a **WORKSHOP SEAT TRANSFER** banner.
- Review the shopper's request in your inbox, then click **Mark Resolved** or **Decline Request** on the banner. Each action asks for an inline confirmation (**Confirm** / **Cancel**) before saving and unlocking the shipping form.
- Hold resolutions support an optional resolution note (up to 500 characters). When you mark a cancellation hold as resolved, any pending or scheduled digital gift-card deliveries on that order are cancelled automatically, and closing a hold sends an automated buyer status email.

#### Handling Order Claims

When a shopper submits a damaged-item, wrong-item, or exchange claim, an **Order Claim** section appears directly on that order card under **To Ship** and **All Orders**:

- Each claim displays a status pill (**Submitted**, **Under review**, **Approved**, **Resolved**, **Closed**, or **Declined**) along with the specific claimed line items, any structured replacement-variant pick on exchange requests, the shopper's note, and any uploaded photo count.
- Before updating an open claim, you can enter an optional **Resolution note** (up to 500 characters, shown to the shopper).
- Click **Under Review**, **Approve**, **Resolve**, or **Decline** to update the status. Each button shows an inline confirmation (**Confirm** / **Cancel**) before saving and emails the shopper a status update — except gift-recipient claims, which send no buyer email.

#### Moderating Product Q&A

Per-product shopper questions live in **Orders & Fulfillment → Product Q&A** (separate from the store-wide questions in **Shop & Catalog Settings → FAQ**). Open a question, type your reply in the answer box, and click **Publish** to post it immediately or **Reject** to hide it. Publishing updates the product page right away without waiting for a CMS publish and emails the asker with a link to the answer when they provided an email address.

If it ever tells you that you are signed out, click its **Go to CMS Sign-In** link, sign in there, come back to the dashboard and press **Check again** — no harm done. The page as a whole accepts thirty requests a minute (about one page load plus a click per order), after which it asks you to wait a minute.

Marking an order shipped (or delivered, or ready for market pickup) in **Orders & Fulfillment** does three things right away. Their order-status page updates straight away, their milestone email — the "your order just left Landrum" shipping email with the tracking button, a delivery confirmation, or a market pickup-ready notice — sends **immediately on save**, and the "how to use it" email is re-timed to arrive a few days after the box does instead of a few days after they paid. An hourly Stripe sweep still runs behind the scenes as a retry fallback (if an immediate send hits a temporary blip) and to catch manual edits made directly in Stripe (manual Stripe edits send within the hour).

> **Already in Stripe?** You can also update an order manually in Stripe: open the payment (**Payments** → click the order), scroll to **Metadata**, click **Edit metadata**, and save `fulfillment_status` = `shipped`, `tracking_url` = the carrier's tracking link (starting with `https://`), and `shipped_at` = the date.

**Put the status and the tracking link in the same save.** Each milestone email only sends
once per order — on purpose, so fixing a typo later cannot mail somebody twice —
so a tracking link added afterwards will show on their order page but will not
have been in the email they already got.

If you never mark an order shipped, nothing breaks: the customer just does not
get that email, and the "how to use it" one goes out on an assumed 3-day
shipping window instead of a real one.

#### Customer email settings, automated email wording, and shipping cutoff controls

All of these live in **Site Settings → Switches & branding**:

##### Customer email settings

- **Emails to customers · Send a 'how to use it' note after delivery** — off stops it completely, including the ones already waiting in the queue. Products with the **Usage & care** section left blank are skipped either way.
- **Emails to customers · Days after shipping to send it** — shown when the switch above is on. Counted from the day you mark the order shipped in Orders & Fulfillment (or Stripe), not from when it was paid for. Four days is the default (`0`–`60`), which lands it just after most parcels do.
- **Emails to customers · Send a restock reminder for consumables** — sends a one-click reorder link for salves, soaks, body care, and ritual items before they run out. Turning it off also stops reminders already waiting to go out. Apparel, potions, and gift cards are never included.
- **Emails to customers · Days after shipping to send restock reminder** — shown when the switch above is on. Counted from the day you mark the order shipped (`7`–`180`, default `40` days for 2 oz salves). Leave blank to use category defaults (30 days for soaks, 40 for salves, 45 for body and ritual).
- **Emails to customers · Send a welcome-back code to lapsed customers** — once a day, emails a one-time code to anyone whose last order was 75 to 365 days ago, skipping subscribers, unsubscribes, and the shop's own addresses. The subject and body state the discount from the Stripe win-back coupon. Turning it off also stops codes already waiting to go out.
- **Emails to customers · Remind shoppers before reward codes expire** — sends one reminder 5 days before an unused welcome, birthday, Alt-Points, or referral code expires, checking D1 and Stripe first so redeemed, revoked, or opted-out codes are skipped. Turning it off also stops reminders already waiting to go out.
- **Emails to customers · Remind subscribers before a market** — sends one email the day before each market to people who signed up on the Events page.
- **Emails to customers · Remind attendees before a workshop** — sends one transactional reminder email the day before each workshop with venue directions, calendar link, and seat-management link.

The tracking email itself has no switch: it is a fact about somebody's parcel, so it always sends.

##### Automated Email Messages

Open **Site Settings → Switches & branding → Automated Email Messages** to customize the opening message customers see in each automatic email. Leave any box blank to use the shop's built-in wording — order items, totals, tracking links, gift codes, and buttons are always added automatically:

- **Order confirmation email** — sent right after checkout, above the item list, totals, and order-status button.
- **Shipping & tracking email** — sent when an order is marked shipped, above the tracking button and reference number.
- **Post-delivery 'how to use it' email** — opening line above each product's own **Usage & care** tips (edited on each product page).
- **Review request email** — sent after delivery with a direct button to review the item they bought. Keep this honest and un-incentivized: never offer a discount code or freebie in exchange for a review.
- **Replenishment reminder email** — sent weeks after delivery for consumable products, above the item list and one-click restock button.
- **Back-in-stock alert email** — sent to shoppers who asked to be notified when a sold-out or Coming Soon item returns.
- **Day-before market reminder email** — sent the day before an upcoming market above the date, hours, and location.
- **Bundle / gift-set size check email** — sent when someone buys a set that still needs their size or scent pick.
- **Abandoned cart reminder email** — sent once if a shopper leaves checkout unfinished, above the "Finish checking out" link.
- **Birthday club email** — shown above their personal birthday discount code box (the dollar amount and code are always added automatically).
- **Gift card delivery email — extra note from the shop** — optional short welcome line shown under who sent the gift card and before the gift code.
- **Order history login link email** — shown above the one-time "See my orders" button when a shopper looks up past orders.

##### Shipping cutoff controls

- **Site · Show 'order by' shipping countdown** — off by default. When on, shows "Order within 2h 10m to ship today" on cards, product pages, and the cart, counting down to your daily shipping cutoff time. Turn it on only if you can keep that promise every business day.
- **Site · Shipping cutoff time (Eastern Time)** — collapsed by default and always editable so you can set your daily cutoff before turning the countdown on:
  - **Cutoff hour (0–23, Eastern Time)** — 24-hour clock (`12` = noon, `14` = 2:00 PM ET default, `16` = 4:00 PM ET).
  - **Cutoff minute (0–59)** — minutes past the hour (default `0`, e.g. `0` or `30`).
- **Site · Auto-archive past market dates daily** — off by default under `Site Settings` → `Switches & branding`. When turned on, checks your market calendar every morning at 5:00 AM ET and refreshes the live site only when an upcoming event date has passed, moving finished pop-ups to Past Events automatically.

---

### Walkthrough 5c: The "Your Orders" page

`/orders.html` lets a customer who has bought here before see every order
placed with their email — what they bought, the total, whether it has shipped,
the tracking link — and put the same things back in their cart with one
button. **There are no accounts and no passwords.** They type the email they
ordered with, the shop emails them a link, and the link opens their orders.
The link works once and dies after 24 hours; if they want to look again they
ask for a fresh one.

Nothing to set up: it uses the same Resend key that sends gift cards and the
same signing secret the points links use.

**What you can change (Site Settings → Your Orders page):** the small line
above the headline, the headline, the intro paragraph, the email box label
and the note under it, the button text, and the confirmation shown after the
button is pressed. One rule for the confirmation: keep it neutral — "if we
have orders for that address, a link is on its way". The page shows exactly
the same words whether or not that email has ever ordered, so nobody can type
someone else's address into it to find out if they shop here.

**One switch (Site Settings → Switches & branding → Shop · Show the Your Orders
page):** off hides the links to it in the footer and on the thank-you page, and
the page itself shows an "email us" note instead of the form. Orders keep being
recorded either way, so switching it back on shows everything.

**Points:** if **Show Customer Rewards Points** is on, the page also shows the
customer's Alt-Points balance and how far they are from the next reward code.

**Subscribe & Save 10%:** recurring 10% off delivery is enabled automatically on
in-stock, non-coming-soon products in the `salves`, `soaks`, `body`, and `ritual`
categories (excluding gift cards, custom boxes, and bundles), with 30-, 60-, and
90-day delivery cadences. Shoppers can combine recurring Subscribe & Save items
with eligible one-time items in a single mixed-cart checkout (gift cards and
local market pickup cannot be mixed with subscriptions). Once subscribed,
customers manage their own subscriptions on `/orders.html` — they can switch
between 30-, 60-, and 90-day cadences, adjust quantity, skip the next shipment,
pause or resume billing, use send-now to ship right away, or open the Stripe
Billing Portal to update payment methods or cancel.

---

### Walkthrough 6: Pop-Ups, Reviews, Blog, Social Feed & Site Settings

#### A. Pop-Up Markets & Pride Events (Markets & Pop-Ups)
1. Click **Markets & Pop-Ups** in the sidebar.
2. Click **Add Event** under **Upcoming pop-ups**.
3. Fill in the event title, start date (and end date if multi-day), friendly date label (e.g. `Saturday, Oct 12 · 9am–2pm`), location, and event link.
4. **⚠️ Crucial Sales Tax Note**: Always enter the **5-digit ZIP code** for any market where customers can select "Local Market Pickup" during online checkout. Sales tax in South Carolina is based on the exact pickup location, so the ZIP code ensures accurate tax calculation.
5. **Pickup cutoff (hours before start)** (optional): Enter a whole number from `0` to `168` to choose how many hours before event start (in Eastern Time) online booth pickup closes. Leave it blank to use the default cutoff of **6 PM ET the evening before** the first day.
6. **Automated 24-hour pickup reminders & pickup-ready notices:** Paid local market pickup buyers automatically receive a transactional 24-hour pre-market pickup reminder the day before market day (in Eastern Time) with market hours, location, and an order-management link — even if they opted out of marketing emails (orders with active cancellation or switch-to-shipping holds are skipped). Marking a pickup order ready for pickup also sends an immediate pickup-ready notice.
7. **Share your upcoming schedule:** Open **Orders & Fulfillment** and click **Copy Market Post** in the header bar (on narrow or short screens, open **More** → **Copy Market Post**) to copy your upcoming markets and workshops as a ready-to-paste Instagram or Facebook post.

#### A2. Workshops & Classes — selling tickets on the website
Your own ticketed nights (like Potions & Pour Decisions) live in their own list, and people can buy tickets right on the site — no Square link to build.

1. Click **Markets & Pop-Ups** in the sidebar, then **Add Workshop** under **Workshops & classes**.
2. Fill in:
   - **Workshop name** and **Date**.
   - **Date & time as shown on the page** — put the start time in (e.g. `Friday, November 6, 2026 · 6:30pm`). The homepage countdown counts down to that time.
   - **Ticket price ($)** — per person, e.g. `60`.
   - **Tickets available** — how many the website can sell. It counts down by itself as people buy. Only change it to correct the number left (say, after selling a few in person).
   - **Town**, **Venue**, **Street address** and **ZIP** — the ZIP also lets shoppers pick up online orders at the workshop.
   - **Pickup cutoff (hours before start)** (optional) — enter `0`–`168` hours before the workshop starts in Eastern Time to control when online pickup closes. Leave blank for the default **6 PM ET the evening before**.
   - **Short description** — one or two sentences that sell the night. Leave out the price, date and "limited spots": the card already shows those.
   - **What's included** — one short item per line (e.g. `An 8 oz botanical bath soak, your scents`).
   - **Good to know** — one line (e.g. `No experience needed. 21+ for the wine; mocktails for everyone.`).
   - **Ticket image** (optional) — shows next to the ticket in the cart and at checkout. Without one, the logo is used.
3. Leave **Outside ticket link** blank to sell on the website. Only fill it in if you're selling somewhere else (Square, Eventbrite) — the button then sends people there instead.
4. **Save.** A few minutes later the Events page shows the workshop with a **Buy Tickets** button, a **Share** button (texts or copies a link straight to the workshop), and "Only 3 spots left" / "Sold out" as tickets go.

Good to know:
- Tickets go through the same checkout as the shop. There's no shipping and no sales tax on a ticket. Each order shows up in your order emails and the fulfillment dashboard like any other.
- Leave the price or the number of tickets blank and the card says "Tickets coming soon" — handy for announcing a night before tickets open.
- Renaming a workshop is safe, even after tickets have sold: the **Workshop ID** fills itself in the first time you save and never changes, so the count and any shared links carry on.
- **Moving the date of a workshop that hasn't happened yet** (a postponement) keeps its tickets: the people who bought still have their spots, the count left carries on, and shared links still work. Move it by the end of the night it was meant to happen — from the next day on, a new date counts as a brand-new workshop (below).
- **Giving a past workshop a new date** — say, reusing last month's Potions & Pour Decisions for next month — starts a fresh workshop: it gets a new Workshop ID when it's published, and its ticket count starts again from **Tickets available**, so check that number is right for the new night. Links people shared to the past night stay with the past night, which stays in "Recent Appearances".
- The day after the workshop it moves itself to "Recent Appearances" and ticket sales close.

#### B. Publishing Customer Reviews (Customer Reviews)
1. Click **Customer Reviews** in the sidebar.
2. Click **Add Review**.
3. Enter the customer's name, star rating (1–5), review text, and select the product from the dropdown.
4. Check **Feature on homepage?** to showcase their review in the homepage testimonial carousel.
5. Optionally write a short on-brand response in **Reply from Savanna** (shown directly under the review) and attach up to 3 approved snapshots under **Customer photos** (shown as clickable thumbnails on the review card).
6. Optionally fill in **Purchased variant** to note the size, scent, or blend they bought (shown as a tag on the review card), select **Skin type** (`Dry`, `Normal`, `Sensitive`, or `Oily/Combo`) and **Scent strength** (`Subtle`, `Balanced`, or `Bold`) if the reviewer shared them, and set **Seed helpful count** for a starting number of helpful votes.

#### C. Journal / Blog (Journal)
> **Off by default:** The **Journal** section is hidden from the sidebar until you turn on `Site Settings` → `Switches & branding` → `Site · Show the Journal (blog)`, save, and reload `/admin`. While it is off, the Journal page, posts, navigation link, and RSS feed stay hidden.

1. Once enabled, click **Journal** in the sidebar to see the list of posts. Click a post to edit it, or **New** (top right) to write one.
2. (The page title and intro line shown above the post list live under **Site Settings → Journal page**, along with the three small labels every post page carries: the **← Back to Journal** link and the **Newer post** / **Older post** links at the bottom.)
3. Enter the title, date, and a **Short teaser** (1–2 sentences for card previews; it is also the description search engines and social cards show for the post).
4. Write your story in the main content box using the formatting toolbar (bold, italics, headings, bullet lists).
5. Estimated reading time calculates automatically when published!
6. **Every post gets its own web page**, built from the title the **first** time you save (so "Why Magnesium & Arnica?" becomes `yallternativeliving.com/journal/why-magnesium-arnica.html`) -- that is the address the Journal list, the RSS feed, search engines and social cards all use, so it is the one to share. It never changes afterwards, even if you retitle the post, so a link you have already shared keeps working. You never type the address yourself. The featured product you pick shows as a card on the post page with a link to that product's own page and a one-click **Add to Cart**.

#### D. Live Instagram Community Feed
Your Instagram feed is connected directly to your `@yallternativeliving` account via Behold.
Whenever you post photos or reels on Instagram, they automatically appear on the homepage community grid with zero manual data entry in the CMS! (You can toggle the whole feed on/off under **Site Settings → Switches & branding → Site · Show social media feed**).

#### E. Site Settings (Site Settings)
1. Click **Site Settings**.
2. Update homepage headlines (including the **“Shop by Category” discovery section** and the **“Apothecary Matchmaker” quiz banner** under **Homepage**), the footer message and newsletter sign-up copy (shown across every page), About page story text, Contact page copy and form example hints (Name, Email, and Message boxes), or swap non-product photos (homepage hero banner, About bio photo, site logos). The **Shop · Show the product quiz** switch under **Switches & branding** toggles both the Shop quiz and the homepage quiz banner.
3. Under **Switches & branding** (the first thing in the Site Settings section), you can toggle features on or off anytime with simple checkboxes -- including **Show live chat (Tawk.to)**, which hides the chat bubble everywhere without losing your Tawk.to IDs:
   - Restock Email Alerts (a request now really is emailed to the shop -- it
     used to be accepted and discarded)
   - Apothecary Recommendation Quiz
   - Local Market Pickup
   - Live Event Countdown Ticker
   - Scent Filter
   - Apothecary Journal Blog (while it is off, the nav link, the page, the post pages, the
     RSS feed and the search index all stay empty until you switch it on)
   - UGC Social Feed
4. Also under **Site Settings → Switches & branding**, look for
   **Emails to me · Where shop alerts go**. The checkout system watches itself: if an order
   doesn't register after a payment goes through, if sales tax could not be switched on for an order,
   if an hourly job died, or if an email to a customer could not be sent after
   several tries, it emails a short plain-English alert saying what broke, the
   order or session it concerns, and what to check. Type the address those
   alerts should go to, or leave it blank and they go to the shop's order
   mailbox. You will never get more than one email about the same problem in
   any six-hour stretch, so a bad night is one message, not fifty. If an alert
   arrives and you are not sure what it means, forward it to Steven.

   **Two switches in that panel worth understanding in detail:**

   - **Shop · Show Customer Rewards Points** and the four related **Rewards**
     fields (**Rewards · Points name (plural)**, **Rewards · Points name (singular)**,
     **Rewards · Points earned per $1 spent**, and **Rewards · Badge symbol**).
     All five settings stay in sync across the storefront and checkout so the
     earn rate, singular/plural label, badge symbol, and on/off state always
     match. Together they control customer-facing rewards across product cards,
     product detail pages (PDPs), the cart drawer's points-earned preview,
     thank-you page badges, the **Your Orders** page (`/orders.html`,
     Walkthrough 5c), and customer emails (turning the switch off hides points
     badges across those screens and suppresses rewards mentions in customer
     emails, while the configured points-per-dollar rate and labels drive what
     is earned and displayed when on).
   - **Shop · Show Order Lookup Tool**. Order lookup is now consolidated into
     **Your Orders** (`/orders.html`), and `/order-status` and
     `/order-status.html` permanently redirect there; off hides the lookup form
     and shows the contact route instead.
   - **Welcome 10% Off Offer (Pill & Banner Trigger)**. Surfaces the 10%
     first-order newsletter discount in the top announcement bar and a
     dismissible bottom-left floating pill (without auto-opening popups):
     - **Show welcome offer triggers**: Switch off to hide both the announcement
       bar button and the floating teaser pill (the footer signup form stays
       active).
     - **Floating pill label**: Short text shown on the bottom-left teaser pill
       (defaults to `Get 10% Off`).
     - **Announcement bar trigger label**: Short button text appended to the top
       announcement bar (leave blank to hide only the banner button while
       keeping the floating pill).

#### F. Seasonal Hiatus & Shipping Delay Notice
When traveling between pop-up markets, taking time off for the holidays, or experiencing weather shipping delays, you can display an announcement banner across the site and inside the shopping cart:
1. Open **Site Settings → Switches & branding**.
2. Scroll down to **Seasonal Hiatus & Shipping Delay Notice (Turn on/off)**.
3. Check **Turn on seasonal notice** to make it visible.
4. Customize the wording and optional link:
   - **Notice message** (e.g. *Orders placed after Dec 18 will ship Jan 5...*)
   - **Notice link (optional)** (e.g. `events.html`, if you want shoppers to click through to a page)
5. Configure where it appears:
   - **Show in cart drawer**: Displays an amber warning banner at the top of the slide-out cart so shoppers see it before checking out.
   - **Show banner at top of site**: Puts the announcement directly in the top bar on every page (on the homepage it loops with the countdown ticker; on other pages it forms a prominent top banner).
6. When you return: uncheck **Turn on seasonal notice** and click **Save**. The notice disappears completely from both the header and cart drawer, while your message stays saved in the form so you don't have to retype it next time!

#### G. Interactive Apothecary Product Quiz
Shoppers on the Shop page can take a 4-step quiz — three preference questions plus an optional Step 4 for allergen exclusions (such as tree nuts, beeswax, baking soda, essential oils, lanolin, or SLS) — to find their personalized product match.
1. Open **Quiz** in the sidebar.
2. Edit quiz banner headers:
   - **Banner eyebrow**, **Banner title**, and **Banner subtitle**.
3. Edit questions & options (drag questions up or down in the list to change the order shoppers see them):
   - For each answer on the first three preference questions, you can select:
     - **Shop shelf this answer opens**: Which vibe shelf the shop link opens (e.g., Wind-Down & Relaxation, Sore Muscles; used by the first question).
     - **Recommended products**: Specific products to recommend when chosen.
     - **Recommended gift sets**: Curated gift sets to recommend when chosen.
     - **Recommended categories**: Whole categories this answer counts towards (e.g., salves, soaks).
     - **Weight**: An editable whole number from `1` to `100` (default `5`) that controls how strongly this answer counts towards its recommendations; the live Quiz preview shows a `Weight` chip next to each answer so you can compare scoring at a glance.
   - Step 4 is an optional multi-select allergen exclusions step where shoppers check any ingredients to avoid (or choose No Sensitivities) to filter recommendations without adding score weight. Shopper allergen exclusions persist across the Shop, the Quiz, and Product Pages — whenever a shopper visits a product whose **Products → Allergens & exclusions** tags match their saved sensitivities, the product page automatically displays a warning banner with a link to browse alternatives.
4. Internal technical identifiers stay hidden and managed automatically behind the scenes.
5. To edit the homepage `“Apothecary Matchmaker” quiz banner` wording (eyebrow, heading, text, and button label), go to **Site Settings → Homepage**. To show or hide both the Shop quiz and the homepage quiz banner together, toggle **Site Settings → Switches & branding → Shop · Show the product quiz**.

#### H. Wholesale & Stockists (Wholesale & Stockists)
Prospective boutiques, apothecaries, and curated general stores can review wholesale terms and submit a stockist account inquiry on `wholesale.html`.
1. Open **Wholesale & Stockists** in the sidebar.
2. Edit the hero header (**Program eyebrow**, **Page title**, **Page intro**) and program terms (**Terms section title**, **Opening order minimum**, **Reorder minimum**, **Wholesale margin**, **Volume margin tiers** — which also automatically populate the stockist form's **Estimated Order Tier** dropdown — **Small-batch lead time**, **Tester & display policy**, optional **Additional policy & terms rows** such as Payment Terms or Marketplace Policy, optional **Direct ordering / line sheet button label & URL** for Faire Direct or a PDF line sheet, **US shipping terms**, **Inquiry response time**, and **Wholesale email**).
3. Under **Featured wholesale-ready products**, select which catalog items appear as wholesale bestsellers and set each item's **Case pack** (for example, `6-pack`). Live retail prices (MSRP) and product photos pull automatically from **Products**.
4. To temporarily pause new stockist applications during peak market seasons without hiding wholesale terms, switch **Accepting new stockist applications** off and customize **Paused notice heading** and **Paused notice message**. To hide `/wholesale.html` and its footer/shop/FAQ links sitewide, toggle **Site Settings → Switches & branding → Site · Show Wholesale & Stockists page**.
5. Update the inquiry form (**Form eyebrow**, **Form heading**, **Form intro**, **Form retail channel options**, **Form submit button label**, **Form submission confirmation message**) and direct support panel (**Support panel eyebrow**, **Support panel heading**, **Support panel intro**) on the same screen, check the live **Wholesale & Stockists Preview**, and click **Save**.

---

## 4. Photos & Media

- **Uploading Photos via `/admin`:** Whenever you upload a product photo, extra gallery photo, or customer review photo in `/admin`, you can upload JPG, PNG, WebP, or iPhone `.heic`/`.heif` phone photos directly — `.heic`/`.heif` files are converted automatically in the browser before upload, and the build system generates modern, blazing-fast responsive formats (AVIF and WebP) during deploy.
- **Local / Direct Image Addition:** If you or Steven add images directly to `assets/img/`, name them cleanly (e.g. `sleep-salve.jpg`, `sleep-salve-alt1.jpg`), then run `npm run optimize-images`.

---

## 5. The "Edit the File" Way (For Developers & Terminal Work)

If Steven or a developer wants to update the catalog directly in code:
1. Edit the product file(s) in `assets/data/products/*.json`.
2. Compile derived files and HTML markers:
   ```bash
   export PATH="/opt/homebrew/bin:$PATH"; npm run build-data
   ```
3. Run the automated unit and static QA suite (`npm test` reports the current
   suite and assertion counts) to ensure everything passes:
   ```bash
   export PATH="/opt/homebrew/bin:$PATH"; npm test
   ```

---

## 6. What Requires Developer Help

The dashboard gives you control over your entire catalog, promotions, pricing, markets, reviews, and page wording. Only a few structural elements still require a quick edit from Steven:
- Modifying legal policy text on `privacy.html`, `terms.html`, or `policies.html`.
- Modifying global CSS layouts or adding entirely new page templates.

---

## 7. Quick Reference Cheat Sheet

| What You Want to Do | Where in `/admin` | Result |
|---|---|---|
| **Change product price** | `Products` → Click product → `Price` | Price updates on card, modal & checkout in ~3–5 min after Save (~2–4 min with Publish Now) |
| **Add size/scent option** | `Products` → `Variants (Sizes / Scents)` → `Options` → `Price difference` | Dropdown picker appears on product page |
| **Mark one size sold out** | `Products` → `Variants (Sizes / Scents)` → Switch `Sold out?` to ON | Size shows as greyed-out "(Sold out)" in picker |
| **Mark whole item sold out** | `Products` → Set `Stock count` to 0 or uncheck `In stock` | Shows "Sold Out" badge & Restock Email signup |
| **Show low stock urgency** | `Products` → Set `Stock count` to 1, 2, 3, 4, or 5 | Shows "Only X left! — order soon" badge |
| **Restock a sold-out item** | `Orders & Fulfillment` → `Live Inventory` → `+5`, `+10` or type the number → `Save` (filter with `Low Stock (≤5)`, `Sold Out`, `Waitlist`, toggle `Low Stock First`, or click `Print Market Prep`) | The shop shows it at once; nothing to publish |
| **Hide live counts on the shop** | `Site Settings` → `Switches & branding` → untick `Shop · Show live stock counts` | Cards show the last-published count; checkout still uses the live one |
| **Match a Square register item to a product** | Square Dashboard → the item → `SKU` = the product's ID (or list it under `Products` → `Square SKUs (register)`) | Register sales count the Stock count down; the register shows the site's live count |
| **Pause the Square sync** | `Site Settings` → `Switches & branding` → untick `Shop · Sync stock with Square` | Register sales stop counting down and nothing is sent to Square until it's back on |
| **Set up 2+ Multi-Buy Deal** | `Shop & Catalog Settings` → `Multi-buy deals` | Customers mixing qualifying items get auto unit discounts |
| **Run category % off sale** | `Shop & Catalog Settings` → `Category sales` | Sale banner, strikethrough prices & cart discounts |
| **Create gift bundle** | `Shop & Catalog Settings` → `Gift bundles` → Pick products & set the price | Pre-made set at the price you typed |
| **Change free shipping minimum** | `Shop & Catalog Settings` → `Shop details & shipping` → `Free shipping threshold` | Progress bar & checkout threshold update |
| **Update or pause gift wrapping** | `Shop & Catalog Settings` → `Shop details & shipping` → `Gift wrapping` | Toggle `Enable gift wrapping` or set `Gift wrap price` (`$0.01`–`$100.00`) and wording; preview updates live |
| **Add market / pop-up date** | `Markets & Pop-Ups` → Add event (include ZIP code!) | Shows on event list & calculates pickup tax |
| **Set a market or workshop pickup cutoff** | `Markets & Pop-Ups` → `Upcoming pop-ups` or `Workshops & classes` → `Pickup cutoff (hours before start)` | Closes online pickup `0`–`168` hours before event start in Eastern Time (blank = 6 PM ET the evening before) |
| **Copy upcoming markets for social** | `Orders & Fulfillment` → `Copy Market Post` in the header bar (on narrow or short screens, `Orders & Fulfillment` → `More` → `Copy Market Post`) | Copies upcoming markets and workshops as a ready-to-paste Instagram or Facebook post |
| **Sell tickets to a workshop** | `Markets & Pop-Ups` → `Workshops & classes` → Add workshop (price + tickets available, no outside link) | Buy Tickets button on the Events page; spots count down as they sell |
| **Feature customer review** | `Customer Reviews` → Check "Feature on homepage?" (optional `Skin type` & `Scent strength` tags) | Displays in homepage testimonials carousel and shows review tags on the card |
| **Publish blog post** | Turn on `Site Settings` → `Switches & branding` → `Site · Show the Journal (blog)` (off by default, then reload) → `Journal` → Add post with visual editor | Live blog article with calculated read time |
| **Update hero / About story** | `Site Settings` | Text and photos update across homepage & About |
| **Toggle site features** | `Site Settings` → `Switches & branding` | Turn quiz, rewards, ticker, or pickup on/off |
| **Update or pause welcome 10% off triggers** | `Site Settings` → `Switches & branding` → `Welcome 10% Off Offer (Pill & Banner Trigger)` | Toggle `Show welcome offer triggers` (footer signup stays active when off) or edit `Floating pill label` and `Announcement bar trigger label` (blank hides only the banner button) |
| **Make a promo code** | `Orders & Fulfillment` → `Stripe Coupons` in the header bar (on narrow or short screens, `Orders & Fulfillment` → `More` → `Stripe Coupons`; in Stripe, create a Coupon then add a Promotion code — see SETUP-GUIDE Step 3E) | Customers can type it in the cart's "Add promo code" box and see the discount before checkout |
| **Turn the cart's code box off** | `Site Settings` → `Switches & branding` → untick `Shop · Accept promo codes in the cart` | The box disappears and promo codes are disabled at checkout (Stripe's hosted promo field is never enabled) |
| **Edit the "how to use it" email** | `Products` → Click product → `Usage & care` | Same copy the product page shows and the after-delivery email sends |
| **Turn that email off, or move it** | `Site Settings` → `Switches & branding` → `Emails to customers · …` | Switch it off entirely, or change how many days after shipping it goes |
| **Print a packing slip** | `Orders & Fulfillment` → `To Ship` → `Print Packing Slip` | Prints a packing slip with items, chosen free salve, gift note, and address |
| **Moderate product Q&A** | `Orders & Fulfillment` → `Product Q&A` → answer box → `Publish` or `Reject` | Publishes right away on the product page (and emails the asker) or hides it; store-wide FAQ stays in `Shop & Catalog Settings` → `FAQ` |
| **Edit homepage discovery or quiz banner** | `Site Settings` → `Homepage` → `“Shop by Category” discovery section` or `“Apothecary Matchmaker” quiz banner` | Updates the homepage sections; `Shop · Show the product quiz` toggles both the Shop quiz and the homepage quiz banner |
| **Export orders to CSV** | `Orders & Fulfillment` → `All Orders` → `Export CSV` | Downloads a CSV spreadsheet of orders |
| **Resolve or decline an order hold** | `Orders & Fulfillment` → `To Ship` → `HOLD SHIPMENT` or `WORKSHOP SEAT TRANSFER` banner → `Mark Resolved` or `Decline Request` | Covers cancellation, address change, workshop seat transfer, pickup reschedule, and switch-to-shipping holds; confirms inline, unlocks shipping, cancels scheduled gift cards on resolved cancellations, and sends an automated buyer status email (supports optional resolution notes up to 500 characters) |
| **Review or resolve an order claim** | `Orders & Fulfillment` → `To Ship` or `All Orders` → `Order Claim` → optional `Resolution note` → `Under Review`, `Approve`, `Resolve`, or `Decline` | Shows claimed line items and exchange replacement-variant picks, confirms inline, updates the status pill, and emails the shopper (gift-recipient claims send no buyer email) |
| **Manage Subscribe & Save 10% products** | Automatic on in-stock, non-coming-soon products in `salves`, `soaks`, `body`, and `ritual` (excludes gift cards, custom boxes, and bundles) | Offers 30-, 60-, and 90-day cadences and mixed-cart checkout; customers change cadence, adjust quantity, skip shipments, pause or resume billing, send now, or open the Stripe Billing Portal on `/orders.html` |
| **Tag product allergens for shopper warnings** | `Products` → Click product → `Allergens & exclusions` | Powers persistent shopper allergen exclusions across the Shop, Quiz, and Product Pages, showing a PDP warning banner when a product matches saved sensitivities |
| **Tell a customer it shipped** | `Orders & Fulfillment` → `To Ship` → paste tracking link → `Mark Shipped` | Sends the milestone email immediately on save (shipping, delivered, or pickup-ready; hourly sweep handles retries and manual Stripe edits) and updates their Your Orders page (Walkthrough 5b) |
| **Change the wording on the Your Orders page** | `Site Settings` → `Your Orders page` | Headline, intro, labels, button, confirmation (Walkthrough 5c) |
| **Hide the Your Orders page** | `Site Settings` → `Switches & branding` → `Shop · Show the Your Orders page` | Off hides its links and shows an "email us" note on the page |
| **Update wholesale terms & featured SKUs** | `Wholesale & Stockists` | Updates minimums, margins, volume tiers, lead time, shipping/tester policies, featured SKUs, and form/support wording on `wholesale.html` |
| **Choose where "something broke" alerts go** | `Site Settings` → `Switches & branding` → `Emails to me · Where shop alerts go` | Failures behind the scenes are emailed there (blank = the order mailbox), at most one per problem every six hours |

---

*Made with love in Landrum, South Carolina. Y'all Means All.*
