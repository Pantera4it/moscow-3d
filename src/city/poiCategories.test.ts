import { describe, expect, it } from 'vitest';
import { POI_CATEGORIES, categorizePoi, institutionForClasses } from './poiCategories';

describe('D6: категории учреждений по тегам OSM', () => {
  it('медицина: больницы, поликлиники, стоматологии, аптеки', () => {
    expect(categorizePoi('hospital', 'hospital')).toBe('hospital');
    expect(categorizePoi('hospital', 'clinic')).toBe('clinic');
    expect(categorizePoi('doctors', 'doctors')).toBe('clinic');
    expect(categorizePoi('dentist', 'dentist')).toBe('clinic');
    expect(categorizePoi('pharmacy', 'pharmacy')).toBe('pharmacy');
  });

  it('безопасность: полиция и пожарные части', () => {
    expect(categorizePoi('police', 'police')).toBe('police');
    expect(categorizePoi('fire_station', 'fire_station')).toBe('fire');
    expect(POI_CATEGORIES[categorizePoi('fire_station', 'fire_station')!].layerKey).toBe('poiPolice');
  });

  it('торговля и рынки', () => {
    expect(categorizePoi('shop', 'convenience')).toBe('shop');
    expect(categorizePoi('grocery', 'supermarket')).toBe('shop');
    expect(categorizePoi('shop', 'mall')).toBe('mall');
    expect(categorizePoi('grocery', 'marketplace')).toBe('market');
    expect(categorizePoi('marketplace', 'marketplace')).toBe('market');
  });

  it('образование: школы, детские сады, колледжи, вузы, библиотеки', () => {
    expect(categorizePoi('school', 'school')).toBe('school');
    expect(categorizePoi('school', 'kindergarten')).toBe('kindergarten');
    expect(categorizePoi('college', 'college')).toBe('college');
    expect(categorizePoi('college', 'university')).toBe('university');
    expect(categorizePoi('library', 'library')).toBe('library');
    expect(POI_CATEGORIES[categorizePoi('school', 'school')!].layerKey).toBe('poiSchools');
  });

  it('вокзалы, почта, банки, госучреждения/МФЦ, культура, спорт', () => {
    expect(categorizePoi('railway', 'station')).toBe('station');
    expect(categorizePoi('post', 'post_office')).toBe('post');
    expect(categorizePoi('bank', 'bank')).toBe('bank');
    expect(categorizePoi('atm', 'atm')).toBe('atm');
    expect(categorizePoi('town_hall', 'community_centre')).toBe('government');
    expect(categorizePoi('office', 'company', 'МФЦ Мои документы')).toBe('government');
    expect(categorizePoi('museum', 'museum')).toBe('museum');
    expect(categorizePoi('theatre', 'theatre')).toBe('theatre');
    expect(categorizePoi('sports_centre', 'sports_centre')).toBe('sport');
    expect(categorizePoi('restaurant', 'restaurant')).toBe('food');
    expect(categorizePoi('place_of_worship', 'christian')).toBe('religion');
    expect(POI_CATEGORIES[categorizePoi('railway', 'station')!].layerKey).toBe('poiOther');
  });

  it('служебные POI не превращаются в учреждения', () => {
    expect(categorizePoi('gate', 'gate')).toBeNull();
    expect(categorizePoi('parking', 'parking')).toBeNull();
    expect(categorizePoi('playground', 'playground')).toBeNull();
    expect(categorizePoi('waste_basket', 'waste_basket')).toBeNull();
    expect(categorizePoi('railway', 'tram_stop')).toBeNull();
    expect(categorizePoi('railway', 'subway')).toBeNull();
  });

  it('здание с учреждением получает категорию и оттенок только по реальным POI', () => {
    const inst = institutionForClasses(['hospital/clinic', 'pharmacy/pharmacy']);
    expect(inst?.category).toBe('clinic');
    expect(inst?.tint).toBe('#dfe6e8');
    const shopOnly = institutionForClasses(['shop/convenience']);
    expect(shopOnly?.category).toBe('shop');
    expect(shopOnly?.tint).toBeNull();
    expect(institutionForClasses(['gate/gate', 'parking/parking'])).toBeNull();
    expect(institutionForClasses([])).toBeNull();
  });
});
