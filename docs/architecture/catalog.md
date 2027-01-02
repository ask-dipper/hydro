# Collections and variant options

> **Historical reference.** The commerce models moved out of Hydro to [Dipper](https://github.com/ask-dipper/dipper) per the [Dipper & Hydro architecture boundary](https://github.com/ask-dipper/.github/blob/main/ARCHITECTURE.md). Nothing here runs in this repository.

How overlapping collections and merchant-named options join the [Shopify sales model](shopify-model.md) without changing its grain. Everything here is the current catalog applied to all sales, past ones included. Shopify's product snapshot does not say which collections or options applied when an item sold.

## Collections

`dim_collection` has one row per shop and collection. `bridge_product_collection` has one row per shop, product and collection. Smart and manual collections work the same way.

- Each collection gets the full sales of every product in it. Collection rows can therefore add up to more than the total. Never sum them. Ask for the total without a collection, or filter to several collections to count each event once.
- Cube joins sales to product, then to the bridge, then to the collection. The `one_to_many` relationship on `dim_product` makes Cube deduplicate by the sales primary key. Declaring it `many_to_one` inflates sales silently. Direct SQL that joins sales to the bridge repeats events.
- Titles can repeat, and grouping by title combines those collections. Group by handle to separate them.
- A blank collection covers products in no collection, deleted products, and shipping or adjustments without a product.
- Do not split sales across collections. Any weighting would be a business choice the source does not support.

## Variant options

`dim_variant_option` has one row per shop, variant and `option_key`. The key is the option name in lowercase without outer spaces. The original name and value remain beside it. The platform ships no list of options.

A workspace exposes an option by editing its own Cube model:

1. Add a cube on `public.dim_variant_option` with `shop_id`, `variant_key` and `option_key` as primary key.
2. Join it from `dim_variant` as `one_to_one`, fixing one literal `option_key` in the join.
3. Repeat with another cube name for each further option. Several can be used in one query, for sales or inventory.

No dbt model changes, and options that are not declared stay hidden. Commerce dbt/Cube implementations live in [Dipper](https://github.com/ask-dipper/dipper), not Hydro.

- Never join without one fixed key, or match a list of keys. A variant with two matching rows would repeat its sales. To combine synonyms, first build a tested mapping with one value per variant.
- Two option names on one variant that share a key stop publication. Choosing one would hide data.
- A blank value means the variant lacks the option or is no longer in the catalog. For what the customer saw at purchase, use the as-sold variant title on the order line.

## Proof

Commerce catalog fixtures and dbt/Cube proofs moved out of Hydro to [Dipper](https://github.com/ask-dipper/dipper) per the [Dipper & Hydro architecture boundary](https://github.com/ask-dipper/.github/blob/main/ARCHITECTURE.md).
