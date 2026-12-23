A beta for testing: updates from inside the app, and a clock that hardly touches your GPU.

What's New:

⬆️ Updates Inside Fliq: Fliq looks for new versions at start and once a day and tells you in the right-click menu and in the settings. Install them under **App › General › Updates**; nothing is ever installed without your click. On Linux your system asks for your password.

🧪 Beta Channel: Switch the update channel to **Beta** to get new versions earlier. Back on **Release**, Fliq offers the latest finished version again.

🍃 Far Less GPU Load: On KDE and other layer-shell desktops the clock's window is now only as large as the clock instead of the whole monitor, and smooth progress bars, rings and glow effects only draw when something visibly changes. In our test at 3440 × 1440 a clock with a smooth seconds bar went from about 7 % GPU to 0.2 %.

🖱️ Dragging: On layer-shell desktops the clock is now drawn by a helper window while you drag it. On the first drag it needs a short moment before it follows the pointer.

🐛 Fixes: Cancelled calendar events no longer show up. Weather tries again after two minutes when a download fails, and resetting the settings no longer empties it.

⬆️ Upgrading from 2.2: Install this version once by hand. From then on Fliq updates itself. Set the update channel to **Beta** to be offered the next beta.

📦 Quick Install (Fedora):
```
sudo dnf install https://github.com/Dav1d-Fn/Fliq-Desktop-Flipclock/releases/download/v2.3.0-beta.1/Fliq-2.3.0-beta.1-1.x86_64.rpm
```

📝 Tested in a virtual KDE Plasma 6 session on Wayland (Fedora). Not tested yet: the X11 mode, and updating on Windows and Debian / Ubuntu. Something broken on your setup? Please open an issue with your desktop and distro.
