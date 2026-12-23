import { asset } from '@/lib/asset';
import { POSTER_TITLES } from '@/lib/posterTitles';

/** The fictional posters (poster-01…08). No real IP. */
export interface PosterInfo {
  /** 1-based poster index → /poster-0{n}.jpg */
  n: number;
  title: string;
  genre: string;
  /** maturity rating: 0 = ALL, else 7 / 13 / 16 / 18 */
  rating: number;
}

export const POSTERS: PosterInfo[] = [
  { n: 1, title: POSTER_TITLES[0], genre: 'noir thriller', rating: 16 },
  { n: 2, title: POSTER_TITLES[1], genre: 'cozy mystery', rating: 7 },
  { n: 3, title: POSTER_TITLES[2], genre: 'space opera', rating: 13 },
  { n: 4, title: POSTER_TITLES[3], genre: 'animated family', rating: 0 },
  { n: 5, title: POSTER_TITLES[4], genre: 'road-trip drama', rating: 13 },
  { n: 6, title: POSTER_TITLES[5], genre: 'heist', rating: 16 },
  { n: 7, title: POSTER_TITLES[6], genre: 'nature doc', rating: 0 },
  { n: 8, title: POSTER_TITLES[7], genre: 'sci-fi puzzle', rating: 18 },
];

export const posterSrc = (n: number) => asset(`poster-0${n}.jpg`);

export const ratingLabel = (rating: number) => (rating === 0 ? 'ALL' : `${rating}+`);
