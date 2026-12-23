package shopify

// These are the only requests this connector can send. All of them are reads.
const (
	accessQuery = `query Access($collection: ID!) {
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
)
