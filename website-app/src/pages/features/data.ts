import { asset } from '@/lib/asset';
import { POSTER_TITLES } from '@/lib/posterTitles';
/** Invented poster metadata - all films are fictional, no real IP. */

export interface PosterMeta {
  src: string;
  title: string;
  year: number;
  rating: number;
  genre: string;
  synopsis: string;
}

export const POSTER_META: PosterMeta[] = [
  {
    src: asset('poster-01.jpg'),
    title: POSTER_TITLES[0],
    year: 2024,
    rating: 8.1,
    genre: 'noir thriller · 1h 58m',
    synopsis: "A late-night radio host traces a broadcast that shouldn't exist - and answers it.",
  },
  {
    src: asset('poster-02.jpg'),
    title: POSTER_TITLES[1],
    year: 2023,
    rating: 7.6,
    genre: 'cozy autumn mystery · 1h 44m',
    synopsis: 'A letter turns up inside a second-hand book, forty years late - and the bookshop wants it answered.',
  },
  {
    src: asset('poster-03.jpg'),
    title: POSTER_TITLES[2],
    year: 2025,
    rating: 8.4,
    genre: 'space opera · 2h 21m',
    synopsis: 'Two rival salvage crews chase the same dying station - and its last awake passenger.',
  },
  {
    src: asset('poster-04.jpg'),
    title: POSTER_TITLES[3],
    year: 2022,
    rating: 7.9,
    genre: 'animated family · 1h 37m',
    synopsis: 'A lantern-keeper and a lost girl follow a glowing path that only lights up for kindness.',
  },
  {
    src: asset('poster-05.jpg'),
    title: POSTER_TITLES[4],
    year: 2023,
    rating: 7.7,
    genre: 'road-trip drama · 2h 04m',
    synopsis: 'Four estranged siblings, one borrowed car, three thousand miles of unfinished business.',
  },
  {
    src: asset('poster-06.jpg'),
    title: POSTER_TITLES[5],
    year: 2024,
    rating: 8.2,
    genre: 'heist · 1h 51m',
    synopsis: 'Five retired thieves reunite for one final job: a vault built out of mirrors and light.',
  },
  {
    src: asset('poster-07.jpg'),
    title: POSTER_TITLES[6],
    year: 2025,
    rating: 8.8,
    genre: 'nature documentary · 1h 29m',
    synopsis: 'The deep sea makes its own light. Eleven years of filming, and worth every minute.',
  },
  {
    src: asset('poster-08.jpg'),
    title: POSTER_TITLES[7],
    year: 2024,
    rating: 7.5,
    genre: 'sci-fi puzzle · 1h 56m',
    synopsis: 'A man wakes up in a maze of mirrors, and only one of the reflections is lying.',
  },
];
