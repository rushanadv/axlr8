import type { WebGLRenderer } from 'three';
import { APEX } from './apexModel';
import type { CarModelHandle } from './carModel';
import { createFileCar, fetchCar } from './fileCar';
import { KESTREL, RAZOR, VANDAL } from './guestCars';

const FILES = { apex: APEX, kestrel: KESTREL, vandal: VANDAL, razor: RAZOR };

export const loadCar = (renderer: WebGLRenderer, id: keyof typeof FILES): Promise<CarModelHandle> => createFileCar(renderer, FILES[id]);

export const fetchCars = (): void => Object.values(FILES).forEach(fetchCar);
