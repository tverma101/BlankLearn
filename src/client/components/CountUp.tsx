import { useCountUp } from '../motion';

/** A number that counts up to where it stands. */
export default function CountUp({ value }: { value: number }) {
  return <span ref={useCountUp(value)}>{value}</span>;
}
