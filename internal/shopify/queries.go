package shopify

// These are the only requests this connector can send. All but removeMutation are
// reads.
const (
	accessQuery = `query Access($collection: ID!) {
  shop { plan { partnerDevelopment publicDisplayName } }
  currentAppInstallation { accessScopes { handle } }
  collection(id: $collection) { id title }
}`

	productsQuery = `query Products($collection: ID!, $after: String) {
  collection(id: $collection) {
    products(first: 50, after: $after) {
      nodes { id title }
      pageInfo { hasNextPage endCursor }
    }
  }
}`

	// Page sizes keep the worst case below Shopify's limit of 1,000 points a query.
	variantsQuery = `query Variants($product: ID!, $after: String) {
  product(id: $product) {
    variants(first: 10, after: $after) {
      nodes {
        id
        title
        inventoryPolicy
        inventoryItem {
          tracked
          inventoryLevels(first: 50) {
            nodes {
              location { id name }
              quantities(names: ["available"]) { name quantity }
            }
            pageInfo { hasNextPage }
          }
        }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
}`

	// itemsQuery is variantsQuery with what a reorder needs as well.
	itemsQuery = `query Items($product: ID!, $after: String) {
  product(id: $product) {
    createdAt
    variants(first: 10, after: $after) {
      nodes {
        id
        title
        sku
        inventoryPolicy
        inventoryItem {
          tracked
          unitCost { amount }
          inventoryLevels(first: 50) {
            nodes {
              location { id name }
              quantities(names: ["available", "incoming"]) { name quantity }
            }
            pageInfo { hasNextPage }
          }
        }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
}`

	shopQuery = `query Shop { shop { currencyCode ianaTimezone } }`

	// An order also holds a customer's details. These ask for none of them.
	ordersQuery = `query Orders($filter: String!, $after: String) {
  orders(first: 50, after: $after, query: $filter, sortKey: PROCESSED_AT) {
    nodes {
      id
      processedAt
      cancelledAt
      test
      lineItems(first: 20) {
        nodes { quantity currentQuantity variant { id } }
        pageInfo { hasNextPage endCursor }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`

	linesQuery = `query Lines($order: ID!, $after: String) {
  order(id: $order) {
    lineItems(first: 50, after: $after) {
      nodes { quantity currentQuantity variant { id } }
      pageInfo { hasNextPage endCursor }
    }
  }
}`

	sourcesQuery = `query Sources($collection: ID!) {
  collection(id: $collection) {
    sources {
      __typename
      id
      ... on CollectionConditionsSource {
        shareable
        targetType
        inclusion { conditions { __typename } }
      }
    }
  }
}`

	memberQuery = `query Member($collection: ID!, $product: ID!) {
  collection(id: $collection) { hasProduct(id: $product) }
}`

	// The only change this package can make. Shopify's older mutation for this,
	// collectionRemoveProducts, is deprecated.
	removeMutation = `mutation Remove($collection: ID!, $source: ID!, $product: ID!) {
  collectionUpdate(collection: {id: $collection, sourcesToUpdate: [{condition: {id: $source, inclusion: {selectionsToRemove: [{productId: $product}]}}}]}) {
    job { id }
    userErrors { message }
  }
}`
)
