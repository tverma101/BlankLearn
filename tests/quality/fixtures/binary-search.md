# Searching a sorted list

Binary search finds a target in an ordered sequence by repeatedly halving the search interval.

The midpoint index is the floor of the average of the low and high bounds.

The loop invariant states that the target lies within the current bounds.

A sorted array is required because the algorithm discards half the remaining elements.

```ts
function binarySearch(values: number[], target: number): number {
  let low = 0;
  let high = values.length - 1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (values[mid] === target) return mid;
    if (values[mid]! < target) low = mid + 1;
    else high = mid - 1;
  }
  return -1;
}
```

For example, searching [1, 3, 5, 7, 9] for 7 checks 5 then 7.
Sample problem: trace `binarySearch([2, 4, 8, 16], 8)`.

## Note

The tutor traced the pointers on the whiteboard.

Students then wrote their own version in the editor.
