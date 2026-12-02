# Feedback 2026-11-08 (afternoon): nested collections

The user's words, verbatim, with the screenshots described (the screenshot files were not kept).

## N1. Upload a cover without making an item

> we should be able to upload a cover image without it being added as item.

Screenshot 1: the collection page's Customize panel, Cover > "Add a cover". It opens a picker with two tabs, "This collection" and "Library", and a "Search pictures" field over a grid of existing item pictures. There is no way to upload a new picture that is only the cover.

## N2. Subcollections are nested, and their pages stay their own

> I added bathroom as subcollection of apartment. I want to be able to add the collection card inside the apartment. or select certain sub items inside it to pin forward. it should be nested.

> and the side bar bathrooms should be clearly underneath the apartment yk. I tried adding it as a stack but I want the bathroom page to be its own as well. this is the main use case for all this. we got the apartment launch page. underneath that is bathroom, bedroom, etc. each having items, notes, pins inside them. apartment can highlight or read all of them down. or can have its own items. that way I can have a purchase list, and select ones from 3 sub collections.

Screenshot 2: the Apartment collection page (dark, wide). The sidebar's Collections section lists "Apartment 9" and "Bathroom" at the same indent; Bathroom does not read as a child of Apartment. On the page: an empty "Projects / Focuses" row ("Drag items here"), "+ New row", then 9 cards (a lined note, a bathroom photo, an Instagram post, shelf and glass-shelf product cut-outs, the "Restroom" brass sign, a floor register, a wood toilet seat and a tank lever). Four are selected. Two image cards show a raw sha256 file name as their caption ("8d405a978a269c…", "30d0cd801452…"), which should never be shown to a person.

Screenshot 3: on Home's collections strip, a card reading "in Apartment", "Bathroom", "0 ITEMS".

## N3. Modular, any depth, links not copies

> Main thing is, code this in a way thats modular, scalable. Lets say we want to add sub sub collections. That should be easy to do. The mechanics are all the same its just a read hierarchy you know? Adding the product card for an item in the bathroom on the apartment page should not mean that there are 2 items, or that apartment has ownership of it. Its literally just a link to a card under the hood. Same card as bathroom, but maybe we stylize it to look different. Since it belonds to bathroom, it just has a little tag (Bathroom) titled in the card. See what I mean?
