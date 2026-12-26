/** Android enlarges every text in its apps by the size chosen for the whole
 *  phone, also where there is no room to grow. This lets the names in the phone
 *  menu undo what is beyond a quarter; up to there they fit. */
export function fitPhoneMenuToSystemText(): void {
  const root = document.documentElement;
  const probe = document.createElement("span");
  probe.style.cssText = "position:absolute;font-size:100px";
  root.append(probe);
  const size = Number.parseFloat(getComputedStyle(probe).fontSize) / 100;
  probe.remove();
  if (size > 1.25) root.style.setProperty("--nav-label-zoom", (1.25 / size).toFixed(3));
}
